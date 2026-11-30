// Tests for workers/bookedout-clientapp.js (the Booked Out client app). Run: node workers/test-clientapp.mjs
// No network: fetch is mocked; KV and the Durable Objects are in memory (workers/clientapp-devserver.mjs). FAKE clients only.
import assert from 'node:assert/strict';
import W, * as A from './bookedout-clientapp.js';
import { makeEnv } from './clientapp-devserver.mjs';

let pass = 0, fail = 0;
const test = async (n, fn) => { try { await fn(); pass++; console.log('ok   ' + n); } catch (e) { fail++; console.log('FAIL ' + n + '\n     ' + (e && e.stack || e)); } };

const TRADE = '7e57000000000000000000000000000000000001', THER = '7e57000000000000000000000000000000000002';
const realNow = Date.now;
let clock = Date.parse('2026-12-01T16:00:00Z');
Date.now = () => clock;
const calls = [];
let sendStatus = 200, sendDelay = null;
globalThis.fetch = async (url, init) => {
  calls.push({ url: String(url), init });
  if (String(url).includes('oauth2')) return new Response(JSON.stringify({ access_token: 'tok' }), { status: 200 });
  if (sendDelay) await sendDelay();
  return new Response(JSON.stringify({ id: 'm' + calls.length }), { status: sendStatus });
};
const mk = (extra = {}) => makeEnv({ STATUS_KEY: 'desk-key', GMAIL_CLIENT_ID: 'id', GMAIL_CLIENT_SECRET: 'sec', GMAIL_REFRESH_TOKEN: 'ref', ...extra });
const ctx = { waitUntil() {} };
const S = 'https://getbookedoutsolutions.com';
const DK = { 'x-desk-key': 'desk-key' };
const get = (env, p, h = {}) => W.fetch(new Request(S + p, { headers: h }), env, ctx);
const post = (env, p, b, h = {}) => W.fetch(new Request(S + p, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(b) }), env, ctx);
const deskPost = (env, p, b) => post(env, p, b, DK);
const act = async (env, token, kind, data = {}) => { const r = await post(env, '/api/app/action', { token, kind, data }); return { status: r.status, j: await r.json() }; };
const view = async (env, token = TRADE) => (await get(env, `/app/${token}/data.json`)).json();
const st = (env, cid = 'test-plumbing') => env.CLIENT_DO.objs.get(cid).storage;
const acts = (env, cid = 'test-plumbing') => [...st(env, cid).m.entries()].filter(([k]) => k.startsWith('act:')).map(([, v]) => v);
const rec = (env, cid = 'test-plumbing') => st(env, cid).m.get('rec');
const sends = () => calls.filter((c) => c.url.includes('messages/send'));
const decode = (c) => Buffer.from(JSON.parse(c.init.body).raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
const partOf = (mime, type) => { const i = mime.indexOf('Content-Type: ' + type); const body = mime.slice(i).split('\r\n\r\n')[1].split('\r\n--')[0]; return Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8'); };
const alarms = (env) => env.CLIENT_DO.runAlarms(Date.now());
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const tokOf = (link) => link.match(/\/app\/([a-f0-9]+)\//)[1];

const PAYLOADS = {
  message: { text: 'Can you post our new van?' }, priority: { text: 'More water heater jobs' }, rating: { stars: 5, text: 'Great so far' },
  approve_post: { item: 'P1' }, change_post: { item: 'P2', text: 'Use a different photo' }, approve_reply: { item: 'R1' }, change_reply: { item: 'R1', text: 'Say thanks by name' },
  special: { what: 'Winter pipe check for $49', when: 'First 2 weeks of December' }, business_update: { hours: 'Mon to Fri 7 to 5' },
  photos: { photos: [PNG], text: 'Our van' }, vacation: { on: true }, todo_done: { item: 'T2' }, addon_interest: { item: 'A1' },
  referral: { name: 'Sample Friend', phone: '+15555550999' }, staff_link_add: { name: 'Sample Office Manager', email: 'manager@example.com' }, staff_link_off: {},
  lead_won: { item: 'L1', amount: '1,250' }, lead_lost: { item: 'L3' }, pause_request: { text: 'Slow season' }, cancel_request: { text: 'testing' },
};

await test('every action kind is accepted, logged as pending, and shows in the client view', async () => {
  const env = mk();
  assert.deepEqual(Object.keys(PAYLOADS).sort(), [...A.KINDS].sort());
  for (const k of A.KINDS) { const { status, j } = await act(env, TRADE, k, PAYLOADS[k]); assert.equal(status, 200, k + ' ' + JSON.stringify(j)); assert.equal(j.undo_ms, 10000); }
  const log = acts(env);
  assert.equal(log.length, A.KINDS.length);
  assert.ok(log.every((a) => a.status === 'pending'));
  assert.ok(st(env).alarm, 'an alarm is set');
  const d = await view(env);
  assert.equal(d.vacation, true);
  assert.equal(d.approvals.posts.find((p) => p.id === 'P1').status, 'approved');
  assert.equal(d.leads.find((l) => l.id === 'L1').amount, 1250);
  assert.equal(d.priorities[0].text, 'More water heater jobs');
  assert.equal(d.correspondence[0].dir, 'in');
  assert.equal(d.business.status, 'sent');
  assert.equal(d.todo.find((t) => t.id === 'T2').done, true);
});

await test('the alarm emails after 10 s, exact subject prefix, only to rickey@getbookedoutsolutions.com, never twice', async () => {
  const env = mk({ LIVE: 'on' });
  calls.length = 0;
  for (const k of A.KINDS) await act(env, TRADE, k, PAYLOADS[k]);
  clock += 5000; await alarms(env);
  assert.equal(sends().length, 0, 'nothing before 10 s');
  clock += 9000;
  await Promise.all([alarms(env), env.CLIENT_DO.get(env.CLIENT_DO.idFromName('test-plumbing')).fetch('https://room/tick', { method: 'POST', body: '{}' })]);
  const internal = sends().map(decode).filter((m) => /To: rickey@getbookedoutsolutions\.com/.test(m));
  assert.equal(internal.length, A.KINDS.length, 'one email per action even with the alarm and the backup tick at once');
  for (const m of internal) assert.ok(m.match(/\r\nSubject: (.*)\r\n/)[1].startsWith('CLIENT - REPLY NOW: Test Plumbing Co - '));
  const subjects = internal.map((m) => m.match(/\r\nSubject: (.*)\r\n/)[1]);
  assert.ok(subjects.includes('CLIENT - REPLY NOW: Test Plumbing Co - referral'));
  assert.ok(calls.every((c) => c.url.startsWith('https://oauth2.googleapis.com/') || c.url.startsWith('https://gmail.googleapis.com/')));
  assert.ok(acts(env).every((a) => a.mail.state === 'sent' && a.mail.to === A.INTERNAL_TO));
  env.CLIENT_DO.restart('test-plumbing'); clock += 60000; await alarms(env);
  await env.CLIENT_DO.get(env.CLIENT_DO.idFromName('test-plumbing')).fetch('https://room/tick', { method: 'POST', body: '{}' });
  assert.equal(sends().map(decode).filter((m) => /To: rickey@/.test(m)).length, A.KINDS.length, 'restart + tick sends nothing again');
});

await test('undo within 10 s puts things back and cancels the email; late undo refused; other client cannot undo', async () => {
  const env = mk({ LIVE: 'on' });
  calls.length = 0;
  const a = await act(env, TRADE, 'vacation', { on: true });
  assert.equal((await view(env)).vacation, true);
  clock += 9000;
  assert.equal((await post(env, '/api/app/undo', { token: TRADE, id: a.j.id })).status, 200);
  assert.equal((await view(env)).vacation, false);
  clock += 20000; await alarms(env);
  assert.equal(sends().length, 0);
  const b = await act(env, TRADE, 'message', { text: 'hello' });
  clock += 12000;
  assert.equal((await post(env, '/api/app/undo', { token: TRADE, id: b.j.id })).status, 409);
  assert.equal((await post(env, '/api/app/undo', { token: THER, id: b.j.id })).status, 404);
  assert.equal((await post(env, '/api/app/undo', { token: TRADE, id: 'a000000000zzzz' })).status, 404, 'unknown action: clean 404');
  clock += 1000; await alarms(env);
  assert.equal(sends().length, 1);
});

await test('undo at 9.9 s never sends, even when the alarm fires right after', async () => {
  const env = mk({ LIVE: 'on' });
  calls.length = 0;
  const a = await act(env, TRADE, 'approve_post', { item: 'P1' });
  clock += 9900;
  const [u] = await Promise.all([post(env, '/api/app/undo', { token: TRADE, id: a.j.id }), alarms(env)]);
  assert.equal(u.status, 200);
  clock += 60000; await alarms(env);
  await env.CLIENT_DO.get(env.CLIENT_DO.idFromName('test-plumbing')).fetch('https://room/tick', { method: 'POST', body: '{}' });
  assert.equal(sends().length, 0);
  assert.equal(acts(env)[0].status, 'undone');
});

await test('undo after the send is refused cleanly (409, nothing changes)', async () => {
  const env = mk({ LIVE: 'on' });
  const a = await act(env, TRADE, 'approve_post', { item: 'P1' });
  clock += 13000; await alarms(env);
  const u = await post(env, '/api/app/undo', { token: TRADE, id: a.j.id });
  assert.equal(u.status, 409); assert.equal((await u.json()).error, 'too late to undo');
  assert.equal((await view(env)).approvals.posts.find((p) => p.id === 'P1').status, 'approved');
});

await test('undo during a slow send is refused (the send claimed it first); one email only', async () => {
  const env = mk({ LIVE: 'on' });
  calls.length = 0;
  const a = await act(env, TRADE, 'message', { text: 'slow' });
  clock += 13000;
  let release; const gate = new Promise((r) => { release = r; });
  sendDelay = () => gate;
  const sending = alarms(env);
  await new Promise((r) => setTimeout(r, 5));
  const u = await post(env, '/api/app/undo', { token: TRADE, id: a.j.id });
  assert.equal(u.status, 409);
  const tick = env.CLIENT_DO.get(env.CLIENT_DO.idFromName('test-plumbing')).fetch('https://room/tick', { method: 'POST', body: '{}' });
  release(); sendDelay = null;
  await sending; await tick;
  assert.equal(sends().length, 1);
});

await test('an action added during a slow send is kept and emailed on its own alarm', async () => {
  const env = mk({ LIVE: 'on' });
  calls.length = 0;
  const first = await act(env, TRADE, 'message', { text: 'first' });
  clock += 13000;
  let added = null;
  sendDelay = async () => { if (!added) added = await act(env, TRADE, 'priority', { text: 'added during the send' }); };
  await alarms(env);
  sendDelay = null;
  const log = acts(env);
  assert.equal(log.length, 2);
  assert.equal(log.find((x) => x.id === first.j.id).mail.state, 'sent');
  assert.equal(log.find((x) => x.id === added.j.id).status, 'pending');
  clock += 13000; await alarms(env);
  assert.equal(sends().length, 2);
});

await test('simultaneous taps (owner + office manager, client + desk) all stick', async () => {
  const env = mk();
  const add = await act(env, TRADE, 'staff_link_add', { name: 'Sample Manager' });
  const staff = tokOf(add.j.staff_link);
  const fx = structuredClone(rec(env));
  const res = await Promise.all([
    act(env, TRADE, 'approve_post', { item: 'P1' }), act(env, staff, 'approve_reply', { item: 'R1' }), act(env, staff, 'todo_done', { item: 'T2' }),
    act(env, TRADE, 'message', { text: 'one' }), act(env, staff, 'message', { text: 'two' }),
    deskPost(env, '/api/app/desk/record', { record: { ...fx, feed: [{ date: '2026-12-01', text: 'New feed line' }] } }),
  ]);
  assert.ok(res.slice(0, 5).every((r) => r.status === 200));
  const d = await view(env);
  assert.equal(d.approvals.posts.find((p) => p.id === 'P1').status, 'approved');
  assert.equal(d.approvals.replies.find((p) => p.id === 'R1').status, 'approved');
  assert.equal(d.todo.find((t) => t.id === 'T2').done, true);
  assert.ok(d.correspondence.some((c) => c.text === 'one') && d.correspondence.some((c) => c.text === 'two'));
  assert.equal(d.feed[0].text, 'New feed line');
});

await test('desk re-save never resets what the client did; force:true on an item does', async () => {
  const env = mk();
  const old = structuredClone(rec(env));
  await act(env, TRADE, 'approve_post', { item: 'P1' });
  await act(env, TRADE, 'todo_done', { item: 'T2' });
  await act(env, TRADE, 'addon_interest', { item: 'A1' });
  await act(env, TRADE, 'lead_won', { item: 'L1', amount: 300 });
  await act(env, TRADE, 'message', { text: 'my message' });
  await act(env, TRADE, 'priority', { text: 'my priority' });
  await act(env, TRADE, 'vacation', { on: true });
  assert.equal((await deskPost(env, '/api/app/desk/record', { record: old })).status, 200);
  let d = await view(env);
  assert.equal(d.approvals.posts.find((p) => p.id === 'P1').status, 'approved', 'P1 stays approved');
  assert.equal(d.todo.find((t) => t.id === 'T2').done, true);
  assert.equal(d.addons[0].interested, true);
  assert.equal(d.leads.find((l) => l.id === 'L1').status, 'won');
  assert.ok(d.correspondence.some((c) => c.text === 'my message'));
  assert.ok(d.priorities.some((c) => c.text === 'my priority'));
  assert.equal(d.vacation, true);
  const forced = structuredClone(old); forced.approvals.posts[0].force = true;
  await deskPost(env, '/api/app/desk/record', { record: forced });
  d = await view(env);
  assert.equal(d.approvals.posts.find((p) => p.id === 'P1').status, 'new', 'force resets that one item');
  assert.equal(d.todo.find((t) => t.id === 'T2').done, true, 'others untouched');
});

await test('undo puts back only the one item it changed', async () => {
  const env = mk();
  await act(env, TRADE, 'approve_post', { item: 'P2' });
  const p1 = await act(env, TRADE, 'approve_post', { item: 'P1' });
  await act(env, TRADE, 'lead_won', { item: 'L1', amount: 100 });
  const lost = await act(env, TRADE, 'lead_lost', { item: 'L1' });
  const m1 = await act(env, TRADE, 'message', { text: 'one' });
  await act(env, TRADE, 'message', { text: 'two' });
  clock += 2000;
  for (const id of [p1.j.id, lost.j.id, m1.j.id]) assert.equal((await post(env, '/api/app/undo', { token: TRADE, id })).status, 200);
  const d = await view(env);
  assert.equal(d.approvals.posts.find((p) => p.id === 'P1').status, 'new');
  assert.equal(d.approvals.posts.find((p) => p.id === 'P2').status, 'approved');
  const l1 = d.leads.find((l) => l.id === 'L1'); assert.equal(l1.status, 'won'); assert.equal(l1.amount, 100);
  assert.ok(d.correspondence.some((c) => c.text === 'two') && !d.correspondence.some((c) => c.text === 'one'));
});

await test('LIVE off sends nothing and marks would_send', async () => {
  const env = mk({ LIVE: 'off' });
  calls.length = 0;
  await act(env, TRADE, 'message', { text: 'hi' });
  clock += 15000; await alarms(env);
  assert.equal(calls.length, 0);
  assert.equal(acts(env)[0].mail.state, 'would_send');
  const env2 = mk({ LIVE: undefined });
  await act(env2, TRADE, 'message', { text: 'hi' }); clock += 15000; await alarms(env2);
  assert.equal(calls.length, 0, 'missing LIVE means off');
});

await test('failed sends retry after 1, 2, 5, 10, 30, 60 min and stop after 10 tries with one problem entry', async () => {
  const env = mk({ LIVE: 'on' });
  sendStatus = 500;
  await act(env, TRADE, 'message', { text: 'retry me' });
  clock += 13000; await alarms(env);
  const gaps = [];
  for (let i = 0; i < 9; i++) { const a = acts(env)[0]; gaps.push(Math.round((a.next_try - Date.now()) / 60000)); clock = a.next_try; await alarms(env); }
  assert.deepEqual(gaps, [1, 2, 5, 10, 30, 60, 60, 60, 60]);
  const a = acts(env)[0];
  assert.equal(a.status, 'gave_up'); assert.equal(a.tries, 10);
  const s = await (await get(env, '/api/app/status', DK)).json();
  assert.equal(s.problems.length, 1); assert.match(s.problems[0].text, /gave up after 10 tries/);
  clock += 3600000; await alarms(env);
  assert.equal(acts(env)[0].tries, 10, 'no more tries');
  sendStatus = 200;
});

await test('data.json never writes', async () => {
  const env = mk();
  await view(env);
  const before = st(env).puts;
  for (let i = 0; i < 3; i++) await view(env);
  await get(env, `/app/${TRADE}/`);
  assert.equal(st(env).puts, before);
});

await test('weekly cap: posts + specials max 5 a week, review replies never held, next week shows the rest with no writes', async () => {
  const env = mk();
  clock = Date.parse('2026-12-08T16:00:00Z'); // Tue Dec 8
  const fx = structuredClone(rec(env));
  fx.approvals = { posts: Array.from({ length: 6 }, (_, i) => ({ id: 'W' + i, title: 'Post ' + i, text: 't', status: 'new' })),
    replies: Array.from({ length: 4 }, (_, i) => ({ id: 'RW' + i, review: 'r', reply: 'y', status: 'new' })),
    specials: [{ id: 'S1', title: 'Sp', status: 'ready' }] };
  const pr = await (await deskPost(env, '/api/app/desk/record', { record: fx })).json();
  assert.equal(pr.held, 2);
  let d = await view(env);
  assert.equal(d.approvals.posts.length + d.approvals.specials.length, 5);
  assert.equal(d.approvals.replies.length, 4, 'replies are never held');
  assert.ok(!JSON.stringify(d).includes('sched'));
  await deskPost(env, '/api/app/desk/record', { record: fx });
  d = await view(env); assert.equal(d.approvals.posts.length + d.approvals.specials.length, 5, 'same week re-save');
  clock = Date.parse('2026-12-14T05:30:00Z'); // Sun 11:30 pm Central
  d = await view(env); assert.equal(d.approvals.posts.length + d.approvals.specials.length, 5);
  const puts = st(env).puts;
  clock = Date.parse('2026-12-14T16:00:00Z'); // Mon Dec 14
  d = await view(env); assert.equal(d.approvals.posts.length + d.approvals.specials.length, 7);
  assert.equal(st(env).puts, puts, 'released with no write');
});

await test('therapy: lead identities stripped; inquiries from one source (the record\'s wins); lead actions refused', async () => {
  const env = mk();
  const txt = await (await get(env, `/app/${THER}/data.json`)).text(); const d = JSON.parse(txt);
  assert.deepEqual(d.leads, []);
  assert.equal(d.inquiries.this_month, 5); assert.equal(d.inquiries.last_month, 3); assert.equal(d.wins.leads, 5, 'Home and Inquiries use the same number');
  for (const bad of ['Fake Inquirer', 'health', 'call detail', '555', 'a@example.com']) assert.ok(!txt.includes(bad), 'leaked ' + bad);
  const fx = structuredClone(rec(env, 'test-therapy'));
  delete fx.wins;
  await deskPost(env, '/api/app/desk/record', { record: fx });
  assert.ok(!JSON.stringify(rec(env, 'test-therapy')).includes('Fake Inquirer'));
  clock = Date.parse('2026-12-01T03:00:00Z'); // Nov 30, 9 pm Central: still November
  const inq = A.inquiries({ leads: [{ date: '2026-11-28' }, { date: '2026-11-20' }, { date: '2026-10-02' }] });
  assert.deepEqual([inq.this_month, inq.last_month, inq.month], [2, 1, '2026-11']);
  assert.equal((await act(env, THER, 'lead_won', { item: 'Q1' })).status, 403);
});

await test('card digits and billing notes never reach the client view', async () => {
  const env = mk();
  const txt = await (await get(env, `/app/${TRADE}/data.json`)).text();
  assert.ok(!txt.includes('4242') && !txt.includes('4111') && !/card_last4/.test(txt) && !txt.includes('should never show'));
  const d = JSON.parse(txt);
  assert.equal(d.billing.square_link, 'https://square.link/u/SAMPLE'); assert.equal(d.billing.note, undefined);
  const out = A.stripCards({ card: 'x', card_number: '1', cardNumber: '2', pan: '3', cvv: '4', CVC: '5', exp_month: 1, business_card: 'keep me',
    order: 'order 1234567890123456 ok', luhn: 'pay 4111-1111-1111-1111 now', phone: '+1 615 555 0100' });
  assert.deepEqual(Object.keys(out).sort(), ['business_card', 'luhn', 'order', 'phone']);
  assert.equal(out.luhn, 'pay [removed] now'); assert.equal(out.order, 'order 1234567890123456 ok');
});

await test('office manager: one link, no billing, limits; owner turns it off; its link is emailed to them (branded)', async () => {
  const env = mk({ LIVE: 'on' });
  await deskPost(env, '/api/app/desk/record', { record: { id: 'real-shop', kind: 'trade', business_name: 'Sample Real Shop', email: 'boss@example.com' } });
  const owner = tokOf((await deskPost(env, '/api/app/desk/reset', { id: 'real-shop' }).then((r) => r.json())).link);
  calls.length = 0;
  const add = await act(env, owner, 'staff_link_add', { name: 'Sample Manager', email: 'mgr@example.com' });
  assert.equal(add.status, 200); assert.equal(add.j.emailed, true);
  const staff = tokOf(add.j.staff_link);
  const d = await view(env, staff);
  assert.equal(d.role, 'staff'); assert.equal(d.billing, undefined); assert.equal(d.staff, undefined);
  for (const k of ['staff_link_add', 'staff_link_off', 'cancel_request', 'pause_request']) assert.equal((await act(env, staff, k, { name: 'x' })).status, 403, k);
  assert.equal((await act(env, owner, 'staff_link_add', { name: 'Second' })).status, 400);
  clock += 13000; await alarms(env);
  const mail = sends().map(decode).find((m) => /To: mgr@example\.com/.test(m));
  assert.ok(mail, 'manager emailed');
  const h = partOf(mail, 'text/html');
  assert.ok(h.includes(`/app/${staff}/install`), 'manager email opens the install page');
  assert.ok(h.includes('https://getbookedoutsolutions.com/assets/clientapp/icon-192.png') && h.includes(`/app/${staff}/`) && h.includes('Rickey Hallor, Booked Out Solutions') && h.includes('#16204A'));
  assert.ok(partOf(mail, 'text/plain').includes(`/app/${staff}/`));
  assert.equal((await act(env, owner, 'staff_link_off', {})).status, 200);
  assert.equal((await get(env, `/app/${staff}/data.json`)).status, 404);
});

await test('undo of an office manager link removes the link and cancels the email to them', async () => {
  const env = mk({ LIVE: 'on' });
  calls.length = 0;
  const add = await act(env, TRADE, 'staff_link_add', { name: 'Undo Me', email: 'undo@example.com' });
  clock += 3000;
  assert.equal((await post(env, '/api/app/undo', { token: TRADE, id: add.j.id })).status, 200);
  assert.equal((await get(env, `/app/${tokOf(add.j.staff_link)}/`)).status, 404);
  clock += 60000; await alarms(env);
  assert.equal(sends().length, 0);
  assert.equal((await view(env)).staff, null);
});

await test('desk link reset: new owner and office manager links, old ones dead; desk key only in the header', async () => {
  const env = mk();
  const add = await act(env, TRADE, 'staff_link_add', { name: 'Sample Manager' });
  const oldStaff = tokOf(add.j.staff_link);
  assert.equal((await post(env, '/api/app/desk/reset', { id: 'test-plumbing' }, { 'x-desk-key': 'nope' })).status, 403);
  assert.equal((await post(env, '/api/app/desk/reset', { k: 'desk-key', id: 'test-plumbing' })).status, 403, 'key in the body is not accepted');
  assert.equal((await get(env, '/api/app/status?k=desk-key')).status, 403, 'key in the query is not accepted');
  const r = await (await deskPost(env, '/api/app/desk/reset', { id: 'test-plumbing' })).json();
  const nt = tokOf(r.link), ns = tokOf(r.staff_link);
  for (const t of [TRADE, oldStaff]) assert.equal((await get(env, `/app/${t}/data.json`)).status, 404);
  assert.equal((await act(env, TRADE, 'message', { text: 'x' })).status, 404);
  assert.equal((await view(env, nt)).role, 'owner'); assert.equal((await view(env, ns)).role, 'staff');
  const noKey = mk({ STATUS_KEY: undefined });
  assert.equal((await post(noKey, '/api/app/desk/reset', { id: 'test-plumbing' }, { 'x-desk-key': '' })).status, 403);
});

await test('status: 1 business day (Mon to Fri, Central), replies clear it, low ratings flagged', async () => {
  const env = mk();
  clock = Date.parse('2026-12-04T21:00:00Z'); // Fri 3 pm Central
  const m = await act(env, TRADE, 'message', { text: 'Friday question' });
  const low = await act(env, TRADE, 'rating', { stars: 2, text: 'Slow replies' });
  const high = await act(env, TRADE, 'rating', { stars: 4 });
  assert.equal(low.j.flag, true); assert.equal(high.j.flag, undefined);
  const s1 = async (iso) => { clock = Date.parse(iso); return (await get(env, '/api/app/status', DK)).json(); };
  let s = await s1('2026-12-07T20:00:00Z');
  assert.equal(s.waiting.length, 0); assert.equal(s.low_ratings.length, 1); assert.equal(s.low_ratings[0].flag, true);
  s = await s1('2026-12-07T22:00:00Z'); assert.equal(s.waiting.length, 3);
  assert.equal((await deskPost(env, '/api/app/desk/reply', { id: 'test-plumbing', action: m.j.id, text: 'Here you go' })).status, 200);
  s = await s1('2026-12-07T22:00:00Z'); assert.equal(s.waiting.length, 2);
  const d = await view(env); assert.equal(d.correspondence[0].dir, 'out'); assert.equal(d.correspondence[0].text, 'Here you go');
  assert.equal(new Date(A.businessDue('2026-12-05T16:00:00Z')).toISOString(), '2026-12-08T06:00:00.000Z');
});

await test('desk reply moves priorities and business updates along', async () => {
  const env = mk();
  const p = await act(env, TRADE, 'priority', { text: 'More drain jobs' });
  await deskPost(env, '/api/app/desk/reply', { id: 'test-plumbing', action: p.j.id, text: 'On it', status: 'planned' });
  assert.equal((await view(env)).priorities.find((x) => x.text === 'More drain jobs').status, 'planned');
  const b = await act(env, TRADE, 'business_update', { area: 'All of Sample County' });
  await deskPost(env, '/api/app/desk/reply', { id: 'test-plumbing', action: b.j.id, text: 'Updated everywhere', status: 'done' });
  const bz = (await view(env)).business;
  assert.equal(bz.status, 'done'); assert.equal(bz.area, 'All of Sample County'); assert.equal(bz.pending, undefined);
});

await test('token checks: bad, unknown and short tokens get the friendly 404 page', async () => {
  const env = mk();
  for (const p of ['/app/xyz/', '/app/' + 'f'.repeat(40) + '/', '/app/' + 'a'.repeat(31) + '/', '/app/' + TRADE.toUpperCase() + '/']) {
    const r = await get(env, p); assert.equal(r.status, 404, p); assert.match(await r.text(), /Email me my link/);
  }
  assert.equal((await act(env, 'nope', 'message', { text: 'x' })).status, 400);
  assert.equal((await act(env, 'b'.repeat(40), 'message', { text: 'x' })).status, 404);
  assert.equal((await act(env, TRADE, 'hack', {})).status, 400);
  assert.equal((await act(env, TRADE, 'approve_post', { item: 'NOPE' })).status, 400);
  assert.equal((await act(env, TRADE, 'message', { text: '   ' })).status, 400);
  assert.equal((await get(env, `/app/${TRADE}`)).status, 301);
});

await test('business name is HTML-escaped in the page and safe in the boot data', async () => {
  const env = mk();
  const fx = structuredClone(rec(env));
  fx.business_name = '<script>alert(1)</script> & "Bob\'s" </script>';
  await deskPost(env, '/api/app/desk/record', { record: fx });
  const h = await (await get(env, `/app/${TRADE}/`)).text();
  assert.ok(!h.includes('<script>alert(1)'));
  assert.ok(h.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Bob&#39;s&quot;'));
  const boot = h.match(/<script id="boot" type="application\/json">(.*?)<\/script>/)[1];
  assert.ok(!boot.includes('<')); assert.equal(JSON.parse(boot).name, fx.business_name);
  assert.ok(!(await (await get(env, `/app/${TRADE}/install`)).text()).includes('<script>alert(1)'));
});

await test('each link gets its own manifest: name Booked Out, start_url and scope = that link, standalone', async () => {
  const env = mk();
  const r = await get(env, `/app/${TRADE}/manifest.webmanifest`);
  assert.equal(r.headers.get('content-type'), 'application/manifest+json');
  const m = await r.json();
  assert.equal(m.name, 'Booked Out'); assert.equal(m.short_name, 'Booked Out'); assert.equal(m.start_url, `/app/${TRADE}/`); assert.equal(m.scope, `/app/${TRADE}/`); assert.equal(m.display, 'standalone');
  assert.equal((await (await get(env, `/app/${THER}/manifest.webmanifest`)).json()).start_url, `/app/${THER}/`);
  const h = await (await get(env, `/app/${TRADE}/`)).text();
  assert.ok(h.includes(`<link rel="manifest" href="/app/${TRADE}/manifest.webmanifest">`) && h.includes('apple-touch-icon') && h.includes('apple-mobile-web-app-title" content="Booked Out"'));
});

await test('app pages: strict CSP, no inline script or style, true install wording, service worker scope', async () => {
  const env = mk();
  for (const p of [`/app/${TRADE}/`, `/app/${TRADE}/install`, '/app/lost/', '/app/' + 'f'.repeat(40) + '/']) {
    const r = await get(env, p);
    const csp = r.headers.get('content-security-policy') || '';
    assert.match(csp, /script-src 'self'(;|$)/); assert.match(csp, /style-src 'self'(;|$)/); assert.ok(!/unsafe/.test(csp));
    const h = await r.text();
    for (const m of h.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) assert.ok(/\bsrc=/.test(m[1]) || /type="application\/json"/.test(m[1]));
    assert.ok(!/\sstyle=/.test(h));
    assert.ok(!/App Store|Google Play/.test(h));
  }
  assert.ok((await (await get(env, `/app/${TRADE}/install`)).text()).includes("Your Booked Out app for your phone and computer: see everything we're doing for your business in one tap. No app store download needed."));
  const sw = await get(env, '/app/sw.js'); assert.equal(sw.headers.get('service-worker-allowed'), '/app/');
});

await test('photos: up to 5, images only, under 4 MB, stored for the desk viewer (header key only)', async () => {
  const env = mk();
  assert.equal((await act(env, TRADE, 'photos', { photos: Array(6).fill(PNG) })).status, 400);
  assert.equal((await act(env, TRADE, 'photos', { photos: ['data:text/html;base64,PGI+'] })).status, 400);
  const ok = await act(env, TRADE, 'photos', { photos: [PNG, PNG] });
  assert.equal(ok.status, 200);
  const ph = await get(env, `/api/app/desk/photo?a=${ok.j.id}&n=1`, DK);
  assert.equal(ph.status, 200); assert.equal(ph.headers.get('content-type'), 'image/png');
  assert.equal((await get(env, `/api/app/desk/photo?k=desk-key&a=${ok.j.id}&n=1`)).status, 403);
  assert.ok(!A.internalEmail(rec(env), acts(env).find((a) => a.kind === 'photos')).text.includes('k='), 'no key in the email link');
  const u = await act(env, TRADE, 'photos', { photos: [PNG] });
  clock += 2000; await post(env, '/api/app/undo', { token: TRADE, id: u.j.id });
  assert.equal(await env.KV.get(`photo:${u.j.id}:0`), null, 'undone photos removed');
});

await test('desk record: tokens never taken from the desk; new client gets a link; email index', async () => {
  const env = mk();
  const r = await (await deskPost(env, '/api/app/desk/record', { record: { id: 'new-shop', kind: 'trade', business_name: 'Sample New Shop', email: 'New@Example.com', tokens: { owner: 'c'.repeat(40) } } })).json();
  assert.equal(r.ok, true); assert.ok(!r.link.includes('c'.repeat(40)));
  assert.equal(await env.KV.get('tok:' + 'c'.repeat(40)), null);
  assert.equal(await env.KV.get('email:new@example.com'), 'new-shop');
  assert.equal((await deskPost(env, '/api/app/desk/record', { record: { id: 'x', kind: 'weird', business_name: 'x' } })).status, 400);
});

await test('lost link: same answer either way; branded email only with LIVE on and never for TEST records; per-IP limit', async () => {
  const env = mk({ LIVE: 'on' });
  await deskPost(env, '/api/app/desk/record', { record: { id: 'real-ish', kind: 'trade', business_name: 'Sample Shop', email: 'owner2@example.com' } });
  calls.length = 0;
  const a = await (await post(env, '/api/app/lost-link', { email: 'owner2@example.com' })).json();
  const b = await (await post(env, '/api/app/lost-link', { email: 'nobody@example.com' })).json();
  assert.equal(a.message, b.message);
  await post(env, '/api/app/lost-link', { email: 'owner@example.com' }); // TEST record
  await alarms(env);
  assert.equal(sends().length, 1);
  const m = decode(sends()[0]);
  assert.match(m, /To: owner2@example\.com/); assert.match(m, /multipart\/alternative/);
  const owner = st(env, 'real-ish').m.get('tokens').owner;
  assert.ok(partOf(m, 'text/html').includes(`/app/${owner}/`) && partOf(m, 'text/html').includes('icon-192.png'));
  assert.ok(partOf(m, 'text/plain').includes(`/app/${owner}/`));
  const env2 = mk();
  for (let i = 0; i < 12; i++) await post(env2, '/api/app/lost-link', { email: 'owner@example.com' }, { 'cf-connecting-ip': '203.0.113.9' });
  assert.equal(await env2.KV.get(`lostip:203.0.113.9:${new Date(Date.now()).toISOString().slice(0, 13)}`), '10');
  assert.equal(A.lostEmail({ email: 'a@example.com\r\nBcc: x@evil.test', business_name: 'X' }, 'a'.repeat(40)), null);
  assert.ok(!/\r\nBcc/.test(A.mime({ from: 'a', to: 'b@example.com\r\nBcc: c', subject: 's', text: 't' })));
});

await test('monthly recap: branded, real numbers only, Results link', async () => {
  const env = mk();
  const r = await (await get(env, '/api/app/desk/recap?id=test-plumbing&month=2026-11', DK)).json();
  assert.ok(r.recap.link.endsWith(`/app/${TRADE}/#results/wins`));
  assert.match(r.recap.text, /6 new Google reviews \(last month 2\)/);
  assert.ok(r.recap.html.includes('icon-192.png') && r.recap.html.includes('#results/wins') && r.recap.html.includes('#EDB547'));
  assert.equal(r.live, false);
});

await test('rate limit: 30 actions per link per hour, then a friendly message', async () => {
  const env = mk();
  clock = Date.parse('2026-12-02T15:05:00Z');
  for (let i = 0; i < 30; i++) assert.equal((await act(env, TRADE, 'message', { text: 'm' + i })).status, 200);
  const r = await act(env, TRADE, 'message', { text: 'one too many' });
  assert.equal(r.status, 429); assert.match(r.j.message, /wait a little/);
  clock = Date.parse('2026-12-02T16:01:00Z');
  assert.equal((await act(env, TRADE, 'message', { text: 'next hour' })).status, 200);
});

await test('body size checked from content-length before reading (6 MB)', async () => {
  const env = mk();
  let read = false;
  const big = new Request(S + '/api/app/action', { method: 'POST', headers: { 'content-length': String(7 * 1024 * 1024) }, body: 'x' });
  Object.defineProperty(big, 'text', { value: async () => { read = true; return '{}'; } });
  assert.equal((await W.fetch(big, env, ctx)).status, 413); assert.equal(read, false);
});

await test('client Emails and Priorities keep the newest 200; older go to archive keys', async () => {
  const env = mk();
  const stub = env.CLIENT_DO.get(env.CLIENT_DO.idFromName('test-plumbing'));
  for (let i = 0; i < 205; i++) await stub.fetch('https://room/action', { method: 'POST', body: JSON.stringify({ role: 'owner', token: 'room-test-' + (i % 10), kind: 'message', data: { text: 'm' + i } }) });
  assert.equal(st(env).m.get('cs').mail.length, 200);
  assert.ok([...st(env).m.keys()].some((k) => k.startsWith('arch:mail:')));
  assert.equal((await view(env)).correspondence[0].text, 'm204');
});

await test('data.json gives the record\'s own updated time', async () => {
  const env = mk();
  assert.equal((await view(env)).updated, '2026-11-30T14:05:00Z');
});

// ---------- checker round 3
await test('restart mid-send: a sending claim older than 2 minutes is retried with backoff, one problem entry, sent exactly once', async () => {
  const env = mk({ LIVE: 'on' });
  calls.length = 0;
  let completed = 0, first = true;
  sendDelay = () => { if (first) { first = false; return new Promise(() => {}); } completed++; return null; }; // the first send never returns (the room was evicted)
  await act(env, TRADE, 'message', { text: 'evicted mid-send' });
  clock += 13000;
  env.CLIENT_DO.runAlarms(Date.now()); // hangs inside the send
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(acts(env)[0].status, 'sending');
  env.CLIENT_DO.restart('test-plumbing'); // a new instance, rebuilt from storage
  clock += 60000;
  await env.CLIENT_DO.get(env.CLIENT_DO.idFromName('test-plumbing')).fetch('https://room/tick', { method: 'POST', body: '{}' });
  assert.equal(acts(env)[0].status, 'sending', 'not stale yet at 1 minute');
  clock += 70000; // claim is now older than 2 minutes
  await env.CLIENT_DO.get(env.CLIENT_DO.idFromName('test-plumbing')).fetch('https://room/tick', { method: 'POST', body: '{}' });
  let a = acts(env)[0];
  assert.equal(a.status, 'failed'); assert.equal(a.tries, 1); assert.equal(Math.round((a.next_try - Date.now()) / 60000), 1);
  let s = await (await get(env, '/api/app/status', DK)).json();
  assert.equal(s.problems.length, 1); assert.match(s.problems[0].text, /stopped while sending/);
  clock = a.next_try; await alarms(env);
  a = acts(env)[0];
  assert.equal(a.status, 'saved'); assert.equal(a.mail.state, 'sent'); assert.equal(completed, 1, 'one completed send');
  clock += 3600000; await alarms(env);
  await env.CLIENT_DO.get(env.CLIENT_DO.idFromName('test-plumbing')).fetch('https://room/tick', { method: 'POST', body: '{}' });
  assert.equal(completed, 1, 'never again');
  sendDelay = null;
});

await test('desk save refuses an item id reused for different content (409 with the id) unless force:true', async () => {
  const env = mk();
  const fx = structuredClone(rec(env));
  fx.approvals.posts[0].text = 'A completely different post';
  const r = await deskPost(env, '/api/app/desk/record', { record: fx });
  assert.equal(r.status, 409);
  const j = await r.json(); assert.equal(j.id, 'P1'); assert.equal(j.list, 'posts');
  assert.equal(rec(env).approvals.posts[0].text.startsWith('Cold snap'), true, 'nothing saved');
  fx.approvals.posts[0].force = true;
  assert.equal((await deskPost(env, '/api/app/desk/record', { record: fx })).status, 200);
  const same = structuredClone(rec(env)); same.approvals.posts[0].status = 'new';
  assert.equal((await deskPost(env, '/api/app/desk/record', { record: same })).status, 200, 'same content, status change is fine');
});

await test('status waiting list only has kinds that need a reply from us', async () => {
  const env = mk();
  clock = Date.parse('2026-12-04T21:00:00Z');
  await act(env, TRADE, 'approve_post', { item: 'P1' }); await act(env, TRADE, 'todo_done', { item: 'T2' });
  await act(env, TRADE, 'vacation', { on: true }); await act(env, TRADE, 'lead_lost', { item: 'L3' });
  await act(env, TRADE, 'message', { text: 'q' }); await act(env, TRADE, 'change_post', { item: 'P2', text: 'fix' });
  clock = Date.parse('2026-12-08T22:00:00Z');
  const s = await (await get(env, '/api/app/status', DK)).json();
  assert.deepEqual(s.waiting.map((w) => w.kind).sort(), ['change_post', 'message']);
  for (const k of ['message', 'priority', 'rating', 'business_update', 'photos', 'special', 'referral', 'pause_request', 'cancel_request', 'change_post', 'change_reply', 'addon_interest', 'staff_link_add']) assert.ok(A.NEEDS_REPLY.has(k), k);
  for (const k of ['approve_post', 'approve_reply', 'todo_done', 'vacation', 'lead_won', 'lead_lost', 'staff_link_off']) assert.ok(!A.NEEDS_REPLY.has(k), k);
});

await test('the action log keeps one year; older finished actions move to archive keys', async () => {
  const env = mk();
  const storage = st(env);
  storage.m.set('act:aold0000001', { id: 'aold0000001', kind: 'message', at: '2025-10-01T12:00:00Z', status: 'saved', data: {} });
  storage.m.set('act:aold0000002', { id: 'aold0000002', kind: 'message', at: '2026-01-15T12:00:00Z', status: 'saved', data: {} });
  env.CLIENT_DO.restart('test-plumbing');
  await act(env, TRADE, 'message', { text: 'new' });
  assert.ok(!storage.m.has('act:aold0000001'), 'older than a year: moved');
  assert.ok(storage.m.has('act:aold0000002'), 'within a year: kept');
  const arch = [...storage.m.keys()].filter((k) => k.startsWith('arch:acts:2025-10:'));
  assert.equal(arch.length, 1); assert.equal(storage.m.get(arch[0])[0].id, 'aold0000001');
});

await test('rate limit counter lives in the client room (no KV counter keys)', async () => {
  const env = mk();
  await act(env, TRADE, 'message', { text: 'x' });
  assert.ok(![...env.KV.m.keys()].some((k) => k.startsWith('rl:')));
  assert.ok(Object.keys(st(env).m.get('rl')).length === 1);
});

await test('lost link per visitor IP: uses x-bo-client-ip from the front door, and caps the direct caller too', async () => {
  const env = mk();
  for (let i = 0; i < 12; i++) await post(env, '/api/app/lost-link', { email: 'owner@example.com' }, { 'x-bo-client-ip': '198.51.100.7', 'cf-connecting-ip': '203.0.113.1' });
  const hr = new Date(Date.now()).toISOString().slice(0, 13);
  assert.equal(await env.KV.get(`lostip:198.51.100.7:${hr}`), '10');
  assert.equal(await env.KV.get(`lostpeer:203.0.113.1:${hr}`), '10');
  for (let i = 0; i < 3; i++) await post(env, '/api/app/lost-link', { email: 'owner@example.com' }, { 'x-bo-client-ip': '198.51.100.' + (20 + i), 'cf-connecting-ip': '203.0.113.1' });
  assert.equal(await env.KV.get(`lostpeer:203.0.113.1:${hr}`), '13', 'faking the header does not escape the caller cap');
});

// ---------- checker round 4
await test('a resend with the same request id never makes a second action (and photos are stored once per action)', async () => {
  const env = mk({ LIVE: 'on' });
  calls.length = 0;
  const send = async () => { const r = await post(env, '/api/app/action', { token: TRADE, kind: 'photos', rid: 'req-1234abcd', data: { photos: [PNG] } }); return r.json(); };
  const a = await send(), b = await send();
  assert.equal(a.id, b.id); assert.equal(b.repeat, true);
  assert.equal(acts(env).length, 1);
  assert.ok(await env.KV.get(`photo:${a.id}:0`));
  const m1 = await post(env, '/api/app/action', { token: TRADE, kind: 'message', rid: 'req-5678efgh', data: { text: 'hi' } });
  const m2 = await post(env, '/api/app/action', { token: TRADE, kind: 'message', rid: 'req-5678efgh', data: { text: 'hi' } });
  assert.equal((await m1.json()).id, (await m2.json()).id);
  assert.equal((await view(env)).correspondence.filter((c) => c.text === 'hi').length, 1);
  clock += 13000; await alarms(env);
  assert.equal(sends().length, 2, 'one email per real action');
  clock += 864e5 + 1000;
  const late = await (await post(env, '/api/app/action', { token: TRADE, kind: 'message', rid: 'req-5678efgh', data: { text: 'hi' } })).json();
  assert.notEqual(late.id, a.id, 'request ids are kept for a day');
});

await test('a pause or cancel request shows on Billing for the owner (not the office manager)', async () => {
  const env = mk();
  await act(env, TRADE, 'pause_request', { text: 'slow season' });
  const d = await view(env);
  assert.equal(d.billing_request.kind, 'pause_request'); assert.equal(d.billing_request.status, 'received'); assert.ok(d.billing_request.date);
  const add = await act(env, TRADE, 'staff_link_add', { name: 'M' });
  assert.equal((await view(env, tokOf(add.j.staff_link))).billing_request, undefined);
});

Date.now = realNow;
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
