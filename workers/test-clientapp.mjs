// Tests for workers/bookedout-clientapp.js (the Booked Out client app). Run: node workers/test-clientapp.mjs
// No network: fetch is mocked and KV is in memory. FAKE fixture clients only.
import assert from 'node:assert/strict';
import W, * as A from './bookedout-clientapp.js';
import { MemKV, seed } from './clientapp-devserver.mjs';

let pass = 0, fail = 0;
const test = async (n, fn) => { try { await fn(); pass++; console.log('ok   ' + n); } catch (e) { fail++; console.log('FAIL ' + n + '\n     ' + (e && e.stack || e)); } };

const TRADE = '7e57000000000000000000000000000000000001', THER = '7e57000000000000000000000000000000000002';
const realNow = Date.now;
let clock = Date.parse('2026-12-01T16:00:00Z');
Date.now = () => clock;
const calls = [];
let sendStatus = 200;
const fakeFetch = async (url, init) => {
  calls.push({ url: String(url), init });
  if (String(url).includes('oauth2')) return new Response(JSON.stringify({ access_token: 'tok' }), { status: 200 });
  return new Response(JSON.stringify({ id: 'm' + calls.length }), { status: sendStatus });
};
globalThis.fetch = fakeFetch;

function mkEnv(extra = {}) { const kv = new MemKV(); seed(kv); return { KV: kv, STATUS_KEY: 'desk-key', LIVE: 'off', GMAIL_CLIENT_ID: 'id', GMAIL_CLIENT_SECRET: 'sec', GMAIL_REFRESH_TOKEN: 'ref', ...extra }; }
const ctx = { waitUntil() {} };
const S = 'https://getbookedoutsolutions.com';
const get = (env, p) => W.fetch(new Request(S + p), env, ctx);
const post = (env, p, b) => W.fetch(new Request(S + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }), env, ctx);
const act = async (env, token, kind, data = {}) => { const r = await post(env, '/api/app/action', { token, kind, data }); return { status: r.status, j: await r.json() }; };
const sends = () => calls.filter((c) => c.url.includes('messages/send'));
const decode = (c) => { const raw = JSON.parse(c.init.body).raw.replace(/-/g, '+').replace(/_/g, '/'); return Buffer.from(raw, 'base64').toString('utf8'); };
const bodyOf = (mimeText) => Buffer.from(mimeText.split('\r\n\r\n').slice(1).join(''), 'base64').toString('utf8');
const acts = async (env, cid) => JSON.parse(await env.KV.get('acts:' + cid));
const rec = async (env, cid) => JSON.parse(await env.KV.get('client:' + cid));
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const PAYLOADS = {
  message: { text: 'Can you post our new van?' },
  priority: { text: 'More water heater jobs' },
  rating: { stars: 5, text: 'Great so far' },
  approve_post: { item: 'P1' },
  change_post: { item: 'P2', text: 'Use a different photo' },
  approve_reply: { item: 'R1' },
  change_reply: { item: 'R1', text: 'Say thanks by name' },
  special: { what: 'Winter pipe check for $49', when: 'First 2 weeks of December' },
  business_update: { hours: 'Mon to Fri 7 to 5' },
  photos: { photos: [PNG], text: 'Our van' },
  vacation: { on: true },
  todo_done: { item: 'T2' },
  addon_interest: { item: 'A1' },
  referral: { name: 'Sample Friend', phone: '+15555550999' },
  staff_link_add: { name: 'Sample Office Manager' },
  staff_link_off: {},
  lead_won: { item: 'L1', amount: '1,250' },
  lead_lost: { item: 'L3' },
  pause_request: { text: 'Slow season' },
  cancel_request: { text: 'testing' },
};

await test('every action kind is accepted, saved pending, logged, and queued', async () => {
  const env = mkEnv();
  assert.deepEqual(Object.keys(PAYLOADS).sort(), [...A.KINDS].sort());
  for (const k of A.KINDS) {
    const { status, j } = await act(env, TRADE, k, PAYLOADS[k]);
    assert.equal(status, 200, k + ' ' + JSON.stringify(j)); assert.equal(j.ok, true); assert.equal(j.undo_ms, 10000);
  }
  const log = await acts(env, 'test-plumbing');
  assert.equal(log.length, A.KINDS.length);
  assert.ok(log.every((a) => a.status === 'pending'));
  assert.equal(JSON.parse(await env.KV.get('queue')).length, A.KINDS.length);
  const r = await rec(env, 'test-plumbing');
  assert.equal(r.vacation, true);
  assert.equal(r.approvals.posts.find((p) => p.id === 'P1').status, 'approved');
  assert.equal(r.leads.find((l) => l.id === 'L1').amount, 1250);
  assert.equal(r.priorities[0].text, 'More water heater jobs');
  assert.equal(r.correspondence[0].dir, 'in');
  assert.equal(r.business.status, 'sent');
});

await test('cron emails after 10 s, exact subject prefix, only to rickey@getbookedoutsolutions.com', async () => {
  const env = mkEnv({ LIVE: 'on' });
  calls.length = 0;
  for (const k of A.KINDS) await act(env, TRADE, k, PAYLOADS[k]);
  clock += 5000;
  await A.tick(env, Date.now(), fakeFetch);
  assert.equal(sends().length, 0, 'nothing before 10 s');
  clock += 9000;
  await A.tick(env, Date.now(), fakeFetch);
  assert.equal(sends().length, A.KINDS.length);
  for (const c of sends()) {
    const m = decode(c);
    assert.match(m, /^From: .*\r\nTo: rickey@getbookedoutsolutions\.com\r\n/);
    const subj = m.match(/\r\nSubject: (.*)\r\n/)[1];
    assert.ok(subj.startsWith('CLIENT - REPLY NOW: Test Plumbing Co - '), subj);
  }
  const subjects = sends().map((c) => decode(c).match(/\r\nSubject: (.*)\r\n/)[1]);
  assert.ok(subjects.includes('CLIENT - REPLY NOW: Test Plumbing Co - referral'));
  assert.ok(subjects.includes('CLIENT - REPLY NOW: Test Plumbing Co - post approved'));
  assert.ok(calls.every((c) => c.url.startsWith('https://oauth2.googleapis.com/') || c.url.startsWith('https://gmail.googleapis.com/')));
  const log = await acts(env, 'test-plumbing');
  assert.ok(log.every((a) => a.mail && a.mail.state === 'sent' && a.mail.to === A.INTERNAL_TO));
  assert.equal(JSON.parse(await env.KV.get('queue')).length, 0);
  await A.tick(env, Date.now(), fakeFetch);
  assert.equal(sends().length, A.KINDS.length, 'never sent twice');
});

await test('undo within 10 s puts things back and cancels the email; late undo refused', async () => {
  const env = mkEnv({ LIVE: 'on' });
  calls.length = 0;
  const a = await act(env, TRADE, 'vacation', { on: true });
  assert.equal((await rec(env, 'test-plumbing')).vacation, true);
  clock += 9000;
  const u = await post(env, '/api/app/undo', { token: TRADE, id: a.j.id });
  assert.equal(u.status, 200);
  assert.equal((await rec(env, 'test-plumbing')).vacation, false);
  clock += 20000;
  await A.tick(env, Date.now(), fakeFetch);
  assert.equal(sends().length, 0);
  const b = await act(env, TRADE, 'message', { text: 'hello' });
  clock += 12000;
  const late = await post(env, '/api/app/undo', { token: TRADE, id: b.j.id });
  assert.equal(late.status, 409);
  clock += 1000;
  await A.tick(env, Date.now(), fakeFetch);
  assert.equal(sends().length, 1);
  const bad = await post(env, '/api/app/undo', { token: THER, id: b.j.id });
  assert.equal(bad.status, 404, 'another client cannot undo it');
});

await test('LIVE off sends nothing, marks would_send', async () => {
  const env = mkEnv({ LIVE: 'off' });
  calls.length = 0;
  await act(env, TRADE, 'message', { text: 'hi' });
  clock += 15000;
  await A.tick(env, Date.now(), fakeFetch);
  assert.equal(calls.length, 0);
  const log = await acts(env, 'test-plumbing');
  assert.equal(log[0].mail.state, 'would_send');
  assert.ok(log[0].mail.subject.startsWith(A.SUBJECT_PREFIX));
  const env2 = mkEnv({ LIVE: undefined });
  await act(env2, TRADE, 'message', { text: 'hi' }); clock += 15000;
  await A.tick(env2, Date.now(), fakeFetch);
  assert.equal(calls.length, 0, 'missing LIVE means off');
});

await test('a failed send stays queued, goes on the problems list, and is retried next tick', async () => {
  const env = mkEnv({ LIVE: 'on' });
  calls.length = 0; sendStatus = 500;
  await act(env, TRADE, 'message', { text: 'retry me' });
  clock += 15000;
  await A.tick(env, Date.now(), fakeFetch);
  assert.equal(JSON.parse(await env.KV.get('queue')).length, 1);
  assert.equal(JSON.parse(await env.KV.get('problems')).length, 1);
  sendStatus = 200; clock += 60000;
  await A.tick(env, Date.now(), fakeFetch);
  assert.equal(JSON.parse(await env.KV.get('queue')).length, 0);
  assert.equal((await acts(env, 'test-plumbing'))[0].mail.state, 'sent');
});

await test('therapy: lead identities stripped on the server (view and desk save), lead actions refused', async () => {
  const env = mkEnv();
  const r = await get(env, `/app/${THER}/data.json`);
  const txt = await r.text(); const d = JSON.parse(txt);
  assert.deepEqual(d.leads, []);
  assert.equal(typeof d.inquiries.this_month, 'number');
  for (const bad of ['Fake Inquirer', 'health', 'call detail', '555', 'a@example.com']) assert.ok(!txt.includes(bad), 'leaked ' + bad);
  const fx = await rec(env, 'test-therapy');
  const pr = await post(env, '/api/app/desk/record', { k: 'desk-key', record: fx });
  assert.equal(pr.status, 200);
  const saved = JSON.stringify(await rec(env, 'test-therapy'));
  assert.ok(!saved.includes('Fake Inquirer') && !saved.includes('health'), 'stored record has no identities');
  const w = await act(env, THER, 'lead_won', { item: 'Q1' });
  assert.equal(w.status, 403);
  const msg = A.internalEmail(await rec(env, 'test-therapy'), { kind: 'message', at: new Date().toISOString(), data: { text: 'x' }, by: 'owner', id: 'a1' });
  assert.ok(!msg.text.includes('Fake Inquirer'));
});

await test('card digits never reach the client view or the stored record', async () => {
  const env = mkEnv();
  const txt = await (await get(env, `/app/${TRADE}/data.json`)).text();
  assert.ok(!txt.includes('4242') && !txt.includes('4111') && !/card_last4/.test(txt), txt.slice(0, 200));
  const d = JSON.parse(txt);
  assert.equal(d.billing.square_link, 'https://square.link/u/SAMPLE');
  assert.equal(d.billing.price, 297);
  const fx = await rec(env, 'test-plumbing');
  fx.billing.card = { number: '4000 0566 5566 5556', exp_month: 12 };
  fx.billing.cvv = '123';
  await post(env, '/api/app/desk/record', { k: 'desk-key', record: fx });
  const saved = JSON.stringify(await rec(env, 'test-plumbing'));
  assert.ok(!saved.includes('4000 0566') && !saved.includes('"cvv"') && !saved.includes('card_last4'));
  assert.deepEqual(A.stripCards({ a: 'call 615-555-0100', n: 'card 5555555555554444 x' }), { a: 'call 615-555-0100', n: 'card [removed] x' });
});

await test('office manager link: one only, no billing, cannot make links or ask to cancel, owner can turn it off', async () => {
  const env = mkEnv();
  const add = await act(env, TRADE, 'staff_link_add', { name: 'Sample Manager' });
  assert.equal(add.status, 200);
  const st = add.j.staff_link.match(/\/app\/([a-f0-9]+)\//)[1];
  const d = await (await get(env, `/app/${st}/data.json`)).json();
  assert.equal(d.role, 'staff'); assert.equal(d.billing, undefined); assert.equal(d.staff, undefined);
  assert.equal((await act(env, st, 'staff_link_add', { name: 'x' })).status, 403);
  assert.equal((await act(env, st, 'staff_link_off', {})).status, 403);
  assert.equal((await act(env, st, 'cancel_request', {})).status, 403);
  assert.equal((await act(env, st, 'pause_request', {})).status, 403);
  assert.equal((await act(env, st, 'message', { text: 'hi from the office' })).status, 200);
  assert.equal((await act(env, TRADE, 'staff_link_add', { name: 'Second' })).status, 400, 'only one staff link');
  const owner = await (await get(env, `/app/${TRADE}/data.json`)).json();
  assert.equal(owner.staff.name, 'Sample Manager');
  assert.equal((await act(env, TRADE, 'staff_link_off', {})).status, 200);
  assert.equal((await get(env, `/app/${st}/data.json`)).status, 404, 'staff link dead');
  assert.equal((await act(env, st, 'message', { text: 'x' })).status, 404);
});

await test('undo of an office manager link removes that link', async () => {
  const env = mkEnv();
  const add = await act(env, TRADE, 'staff_link_add', { name: 'Undo Me' });
  const st = add.j.staff_link.match(/\/app\/([a-f0-9]+)\//)[1];
  clock += 3000;
  assert.equal((await post(env, '/api/app/undo', { token: TRADE, id: add.j.id })).status, 200);
  assert.equal((await get(env, `/app/${st}/`)).status, 404);
  assert.equal((await rec(env, 'test-plumbing')).tokens.staff, null);
});

await test('desk link reset: new link works, old link stops at once; desk needs the key', async () => {
  const env = mkEnv();
  assert.equal((await post(env, '/api/app/desk/reset', { k: 'wrong', id: 'test-plumbing' })).status, 403);
  assert.equal((await post(env, '/api/app/desk/reset', { id: 'test-plumbing' })).status, 403);
  const r = await (await post(env, '/api/app/desk/reset', { k: 'desk-key', id: 'test-plumbing' })).json();
  const nt = r.link.match(/\/app\/([a-f0-9]+)\//)[1];
  assert.notEqual(nt, TRADE);
  assert.equal((await get(env, `/app/${TRADE}/`)).status, 404);
  assert.equal((await get(env, `/app/${TRADE}/data.json`)).status, 404);
  assert.equal((await act(env, TRADE, 'message', { text: 'x' })).status, 404);
  assert.equal((await get(env, `/app/${nt}/`)).status, 200);
  const noKey = mkEnv({ STATUS_KEY: undefined });
  assert.equal((await post(noKey, '/api/app/desk/reset', { k: '', id: 'test-plumbing' })).status, 403, 'no STATUS_KEY set = locked');
});

await test('status: 1 business day (Mon to Fri, Central), replies clear it, low ratings flagged', async () => {
  const env = mkEnv();
  clock = Date.parse('2026-12-04T21:00:00Z'); // Fri Dec 4, 3:00 pm Central
  const m = await act(env, TRADE, 'message', { text: 'Friday question' });
  const low = await act(env, TRADE, 'rating', { stars: 2, text: 'Slow replies' });
  const high = await act(env, TRADE, 'rating', { stars: 4 });
  assert.equal(low.j.flag, true); assert.equal(high.j.flag, undefined);
  const st = async (iso) => { clock = Date.parse(iso); return (await get(env, '/api/app/status?k=desk-key')).json(); };
  let s = await st('2026-12-07T20:00:00Z'); // Mon 2 pm Central
  assert.equal(s.waiting.length, 0, 'weekend does not count');
  assert.equal(s.low_ratings.length, 1); assert.equal(s.low_ratings[0].flag, true); assert.equal(s.low_ratings[0].stars, 2);
  s = await st('2026-12-07T22:00:00Z'); // Mon 4 pm Central
  assert.equal(s.waiting.length, 3);
  const rp = await post(env, '/api/app/desk/reply', { k: 'desk-key', id: 'test-plumbing', action: m.j.id, text: 'Here you go' });
  assert.equal(rp.status, 200);
  s = await st('2026-12-07T22:00:00Z');
  assert.equal(s.waiting.length, 2);
  assert.ok(!s.waiting.some((w) => w.id === m.j.id));
  const r = await rec(env, 'test-plumbing');
  assert.equal(r.correspondence[0].dir, 'out'); assert.equal(r.correspondence[0].text, 'Here you go');
  assert.equal((await get(env, '/api/app/status?k=nope')).status, 403);
  // weekend start: Sat 10 am -> due Tue 0:00 Central
  assert.equal(new Date(A.businessDue('2026-12-05T16:00:00Z')).toISOString(), '2026-12-08T06:00:00.000Z');
});

await test('desk reply moves priorities and business updates along', async () => {
  const env = mkEnv();
  const p = await act(env, TRADE, 'priority', { text: 'More drain jobs' });
  await post(env, '/api/app/desk/reply', { k: 'desk-key', id: 'test-plumbing', action: p.j.id, text: 'On it', status: 'planned' });
  assert.equal((await rec(env, 'test-plumbing')).priorities[0].status, 'planned');
  const b = await act(env, TRADE, 'business_update', { area: 'All of Sample County' });
  await post(env, '/api/app/desk/reply', { k: 'desk-key', id: 'test-plumbing', action: b.j.id, text: 'Updated everywhere', status: 'done' });
  const bz = (await rec(env, 'test-plumbing')).business;
  assert.equal(bz.status, 'done'); assert.equal(bz.area, 'All of Sample County'); assert.equal(bz.pending, undefined);
});

await test('token checks: bad, unknown and short tokens get the friendly 404 page', async () => {
  const env = mkEnv();
  for (const p of ['/app/xyz/', '/app/' + 'f'.repeat(40) + '/', '/app/' + 'a'.repeat(31) + '/', '/app/' + TRADE.toUpperCase() + '/', `/app/${TRADE}/../x`]) {
    const r = await get(env, p); assert.equal(r.status, 404, p);
    assert.match(await r.text(), /Email me my link/);
  }
  assert.equal((await act(env, 'nope', 'message', { text: 'x' })).status, 400);
  assert.equal((await act(env, 'b'.repeat(40), 'message', { text: 'x' })).status, 404);
  assert.equal((await act(env, TRADE, 'hack', {})).status, 400);
  assert.equal((await act(env, TRADE, 'approve_post', { item: 'NOPE' })).status, 400);
  assert.equal((await act(env, TRADE, 'message', { text: '   ' })).status, 400);
  const r = await get(env, `/app/${TRADE}`); assert.equal(r.status, 301);
});

await test('business name is HTML-escaped in the page and safe in the boot data', async () => {
  const env = mkEnv();
  const fx = await rec(env, 'test-plumbing');
  fx.business_name = '<script>alert(1)</script> & "Bob\'s" </script>';
  await post(env, '/api/app/desk/record', { k: 'desk-key', record: fx });
  const h = await (await get(env, `/app/${TRADE}/`)).text();
  assert.ok(!h.includes('<script>alert(1)'), 'raw tag');
  assert.ok(h.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Bob&#39;s&quot;'));
  const boot = h.match(/<script id="boot" type="application\/json">(.*?)<\/script>/)[1];
  assert.ok(!boot.includes('<'));
  assert.equal(JSON.parse(boot).name, fx.business_name);
  const inst = await (await get(env, `/app/${TRADE}/install`)).text();
  assert.ok(!inst.includes('<script>alert(1)'));
});

await test('each link gets its own manifest: name Booked Out, start_url and scope = that link, standalone', async () => {
  const env = mkEnv();
  const r = await get(env, `/app/${TRADE}/manifest.webmanifest`);
  assert.equal(r.headers.get('content-type'), 'application/manifest+json');
  const m = await r.json();
  assert.equal(m.name, 'Booked Out'); assert.equal(m.short_name, 'Booked Out');
  assert.equal(m.start_url, `/app/${TRADE}/`); assert.equal(m.scope, `/app/${TRADE}/`); assert.equal(m.display, 'standalone');
  assert.ok(m.icons.some((i) => i.sizes === '512x512') && m.icons.some((i) => i.sizes === '192x192'));
  const m2 = await (await get(env, `/app/${THER}/manifest.webmanifest`)).json();
  assert.equal(m2.start_url, `/app/${THER}/`);
  const h = await (await get(env, `/app/${TRADE}/`)).text();
  assert.ok(h.includes(`<link rel="manifest" href="/app/${TRADE}/manifest.webmanifest">`));
  assert.ok(h.includes('apple-touch-icon') && h.includes('apple-mobile-web-app-title" content="Booked Out"') && h.includes('apple-mobile-web-app-capable'));
  assert.equal((await get(env, `/app/${TRADE}/`)).headers.get('x-robots-tag'), 'noindex, nofollow');
});

await test('install page has the true wording and no store names', async () => {
  const env = mkEnv();
  const h = await (await get(env, `/app/${TRADE}/install`)).text();
  assert.ok(h.includes("Your Booked Out app for your phone and computer: see everything we're doing for your business in one tap. No app store download needed."));
  assert.ok(!/App Store|Google Play/.test(h));
});

await test('service worker is served with scope /app/', async () => {
  const env = mkEnv();
  const r = await get(env, '/app/sw.js');
  assert.equal(r.status, 200); assert.equal(r.headers.get('service-worker-allowed'), '/app/');
  assert.match(r.headers.get('content-type'), /javascript/);
});

await test('photos: up to 5, images only, under 4 MB, saved in KV for the desk', async () => {
  const env = mkEnv();
  assert.equal((await act(env, TRADE, 'photos', { photos: Array(6).fill(PNG) })).status, 400);
  assert.equal((await act(env, TRADE, 'photos', { photos: ['data:text/html;base64,PGI+'] })).status, 400);
  const big = 'data:image/jpeg;base64,' + 'A'.repeat(Math.ceil(4.2 * 1024 * 1024 * 4 / 3));
  assert.equal((await act(env, TRADE, 'photos', { photos: [big] })).status, 400);
  const ok = await act(env, TRADE, 'photos', { photos: [PNG, PNG] });
  assert.equal(ok.status, 200);
  const ph = await get(env, `/api/app/desk/photo?k=desk-key&a=${ok.j.id}&n=1`);
  assert.equal(ph.status, 200); assert.equal(ph.headers.get('content-type'), 'image/png');
  assert.equal((await get(env, `/api/app/desk/photo?a=${ok.j.id}&n=1`)).status, 403);
});

await test('desk record: tokens never taken from the desk; new client gets a link; email index for lost links', async () => {
  const env = mkEnv();
  const r = await (await post(env, '/api/app/desk/record', { k: 'desk-key', record: { id: 'new-shop', kind: 'trade', business_name: 'Sample New Shop', email: 'New@Example.com', tokens: { owner: 'c'.repeat(40) } } })).json();
  assert.equal(r.ok, true);
  assert.ok(!r.link.includes('c'.repeat(40)));
  assert.equal(await env.KV.get('tok:' + 'c'.repeat(40)), null);
  assert.equal(await env.KV.get('email:new@example.com'), 'new-shop');
  assert.equal((await post(env, '/api/app/desk/record', { k: 'desk-key', record: { id: 'x', kind: 'weird', business_name: 'x' } })).status, 400);
});

await test('lost link: same answer either way; emailed by the cron only with LIVE on and never for TEST records', async () => {
  const env = mkEnv({ LIVE: 'on' });
  await post(env, '/api/app/desk/record', { k: 'desk-key', record: { id: 'real-ish', kind: 'trade', business_name: 'Sample Shop', email: 'owner2@example.com' } });
  calls.length = 0;
  const a = await (await post(env, '/api/app/lost-link', { email: 'owner2@example.com' })).json();
  const b = await (await post(env, '/api/app/lost-link', { email: 'nobody@example.com' })).json();
  assert.equal(a.message, b.message);
  await post(env, '/api/app/lost-link', { email: 'owner@example.com' }); // TEST record
  await A.tick(env, Date.now(), fakeFetch);
  assert.equal(sends().length, 1);
  const m = decode(sends()[0]);
  assert.match(m, /To: owner2@example\.com/);
  const link = (await rec(env, 'real-ish')).tokens.owner;
  assert.ok(bodyOf(m).includes(`/app/${link}/`));
  const off = mkEnv({ LIVE: 'off' }); calls.length = 0;
  await post(off, '/api/app/lost-link', { email: 'owner@example.com' });
  await A.tick(off, Date.now(), fakeFetch);
  assert.equal(calls.length, 0);
});

await test('monthly recap: real numbers only and a Results deep link', async () => {
  const env = mkEnv();
  const r = await (await get(env, '/api/app/desk/recap?k=desk-key&id=test-plumbing&month=2026-11')).json();
  assert.ok(r.recap.link.endsWith(`/app/${TRADE}/#results/wins`));
  assert.match(r.recap.text, /6 new Google reviews \(last month 2\)/);
  assert.match(r.recap.text, /14 new leads/);
  assert.equal(r.live, false);
});

await test('data.json: staff list, recent actions, and nothing secret', async () => {
  const env = mkEnv();
  const txt = await (await get(env, `/app/${TRADE}/data.json`)).text();
  const d = JSON.parse(txt);
  assert.equal(d.name, 'Test Plumbing Co'); assert.equal(d.role, 'owner');
  assert.ok(!txt.includes('"tokens"') && !txt.includes('owner@example.com'));
  assert.equal(d.leads[0].name, 'Sample Lead One', 'trade clients see their leads');
});

Date.now = realNow;
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
