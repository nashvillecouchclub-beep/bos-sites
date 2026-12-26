// Tests for workers/bookedout-signup.js (intake page, Square webhook, engine endpoints). No network. Run: node workers/test-signup.mjs
import * as W from './bookedout-signup.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

let pass = 0, fail = 0;
const test = async (n, fn) => { try { await fn(); pass++; console.log('ok   ' + n); } catch (e) { fail++; console.log('FAIL ' + n + '\n     ' + (e.stack || e.message)); } };

class KV { constructor() { this.m = new Map(); this.puts = 0; }
  async get(k) { return this.m.has(k) ? this.m.get(k) : null; }
  async put(k, v) { this.puts++; this.m.set(k, v); } async delete(k) { this.m.delete(k); }
  async list({ prefix = '' } = {}) { return { keys: [...this.m.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true }; } }

// This worker must never call out (no Square call, no charge). Any fetch fails the run.
let fetches = 0;
globalThis.fetch = async () => { fetches++; throw new Error('no outgoing calls allowed'); };

const KEY = 'k'.repeat(40);
const SIGKEY = 'test-signature-key';
const HOOK = 'https://getbookedoutsolutions.com/api/square/webhook';
const mk = () => ({ KV: new KV(), SIGNUP_KEY: KEY, SQUARE_WEBHOOK_SIGNATURE_KEY: SIGKEY, SQUARE_WEBHOOK_URL: HOOK });
const S = 'https://getbookedoutsolutions.com';
const NOW = Date.parse('2026-12-07T15:00:00Z');
const FIX = JSON.parse(fs.readFileSync(new URL('./signup-payahead-fixtures.json', import.meta.url), 'utf8')).combos;
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const sign = (body, key = SIGKEY, url = HOOK) => crypto.createHmac('sha256', key).update(url + body).digest('base64');
const api = (env, path, body) => W.handle(new Request(S + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ k: KEY, ...body }) }), env, NOW);
const get = (env, path) => W.handle(new Request(S + path), env, NOW);
const hook = (env, ev, sig) => { const b = JSON.stringify(ev); return W.handle(new Request(S + '/api/square/webhook', { method: 'POST', headers: { 'x-square-hmacsha256-signature': sig ?? sign(b), 'content-type': 'application/json' }, body: b }), env, NOW); };
const post = (env, token, fields, ip = '203.0.113.9') => W.handle(new Request(S + '/intake/' + token, { method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-bo-client-ip': ip }, body: new URLSearchParams(fields).toString() }), env, NOW);
const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWx';            // 24 characters like secrets.token_urlsafe(18)
const CSRF = 'csrf-' + 'x'.repeat(20);
const GOOD = { shop: 'Smith Heating (FAKE)', owner_first: 'Mike', email: 'mike@example.com', phone: '615-555-0100', answer_hours: 'Mon to Fri 7 to 6',
  service_area_zips: '37167, 37128', services: 'furnace repair, AC installs', who_decides: 'Mike', who_calls_back: 'Mike' };
const open = (env, extra = {}) => api(env, '/api/signup/intake-open', { subscription_id: 'sub_FAKE1', token_sha: sha(TOKEN), csrf: CSRF,
  prefill: { email: 'mike@example.com', owner_first: 'Mike', shop: 'Smith Heating (FAKE)' }, payahead: null, test: true, ...extra });
const subEv = (id, status, version, extra = {}) => ({ merchant_id: 'M', type: 'subscription.updated', event_id: id, created_at: '2026-12-07T14:00:0' + version + 'Z',
  data: { type: 'subscription', id: 'sub_FAKE1', object: { subscription: { id: 'sub_FAKE1', location_id: W.LOCATION_ID, plan_variation_id: 'VB2OKCPOFXVAJD54P3JCRYDX',
    customer_id: 'cus_FAKE1', status, start_date: '2026-12-07', version, ...extra } } } });

// ------------------------------------------------------------------ signature
await test('signature matches the engine (signups.verify_webhook) on the same vector', async () => {
  // Vector made by the engine's own verify_webhook on the Mac mini, Dec 7 2026 (key "testkey"):
  const body = '{"event_id":"e1","type":"subscription.created"}';
  const engineSig = 'i6x6mrnFkr04YCWdAI+lqY9AggNZnOaxp+B+zNSJ2N4=';
  assert.equal(await W.verifySquare(new TextEncoder().encode(body), engineSig, 'testkey', HOOK), true);
  assert.equal(await W.verifySquare(new TextEncoder().encode(body + ' '), engineSig, 'testkey', HOOK), false);
  assert.equal(await W.verifySquare(new TextEncoder().encode(body), engineSig, 'testkey', HOOK + '/'), false, 'URL is part of the signature');
  assert.equal(await W.verifySquare(new TextEncoder().encode(body), '', 'testkey', HOOK), false);
});

await test('webhook: bad or missing signature refused, nothing stored; no key set = 503', async () => {
  const env = mk();
  assert.equal((await hook(env, subEv('e1', 'ACTIVE', 1), 'bad')).status, 403);
  assert.equal((await hook(env, subEv('e1', 'ACTIVE', 1), '')).status, 403);
  assert.equal(env.KV.m.size, 0);
  const e2 = mk(); delete e2.SQUARE_WEBHOOK_SIGNATURE_KEY;
  assert.equal((await hook(e2, subEv('e1', 'ACTIVE', 1))).status, 503);
  const e3 = mk(); delete e3.SQUARE_WEBHOOK_URL;
  assert.equal((await hook(e3, subEv('e1', 'ACTIVE', 1))).status, 503);
  assert.equal((await get(env, '/api/square/webhook')).status, 405);
});

await test('webhook: idempotent on event_id (a retry changes nothing)', async () => {
  const env = mk();
  assert.deepEqual(await (await hook(env, subEv('e1', 'ACTIVE', 1))).json(), { ok: true });
  const n = env.KV.puts;
  assert.deepEqual(await (await hook(env, subEv('e1', 'ACTIVE', 1))).json(), { ok: true, duplicate: true });
  assert.equal(env.KV.puts, n, 'no writes on a duplicate');
  const ex = await (await get(env, '/api/signup/square-export?k=' + KEY)).json();
  assert.equal(ex.subscriptions.length, 1); assert.equal(ex.events.length, 1);
});

await test('webhook: export is the engine JsonFileSource shape; older versions never win', async () => {
  const env = mk();
  await hook(env, { type: 'customer.created', event_id: 'c1', created_at: '2026-12-07T13:59:00Z', data: { object: { customer: { id: 'cus_FAKE1',
    email_address: 'mike@example.com', given_name: 'Mike', company_name: 'Smith Heating (FAKE)', updated_at: '2026-12-07T13:59:00Z' } } } });
  await hook(env, subEv('e2', 'CANCELED', 3));
  await hook(env, subEv('e1', 'ACTIVE', 1));                         // arrives late, older version
  const ex = await (await get(env, '/api/signup/square-export?k=' + KEY)).json();
  assert.deepEqual(Object.keys(ex.customers), ['cus_FAKE1']);
  assert.equal(ex.customers.cus_FAKE1.email_address, 'mike@example.com');
  assert.equal(ex.customers.cus_FAKE1.given_name, 'Mike');
  assert.equal(ex.customers.cus_FAKE1.company_name, 'Smith Heating (FAKE)');
  assert.equal(ex.subscriptions.length, 1);
  const s = ex.subscriptions[0];
  assert.equal(s.status, 'CANCELED'); assert.equal(s.plan_variation_id, 'VB2OKCPOFXVAJD54P3JCRYDX');
  for (const f of ['id', 'customer_id', 'status', 'start_date', 'location_id']) assert.ok(f in s, f);
  assert.ok(ex.events.find((e) => e.event_id === 'e1').older);
});

await test('webhook: payment and invoice events stored read-only; pause and cancel logged', async () => {
  const env = mk();
  await hook(env, { type: 'payment.updated', event_id: 'p1', created_at: '2026-12-07T14:00:00Z', data: { object: { payment: { id: 'pay_1', status: 'COMPLETED',
    amount_money: { amount: 49700, currency: 'USD' }, customer_id: 'cus_FAKE1', updated_at: '2026-12-07T14:00:00Z', card_details: { card: { last_4: '1111' } } } } } });
  await hook(env, { type: 'invoice.payment_made', event_id: 'i1', created_at: '2026-12-07T14:00:01Z', data: { object: { invoice: { id: 'inv_1', status: 'PAID', subscription_id: 'sub_FAKE1' } } } });
  await hook(env, subEv('e5', 'PAUSED', 2));
  const ex = await (await get(env, '/api/signup/square-export?k=' + KEY)).json();
  assert.equal(ex.payments[0].amount_money.amount, 49700);
  assert.equal(ex.payments[0].card_details, undefined, 'no card details kept');
  assert.deepEqual(ex.events.map((e) => e.type).sort(), ['invoice.payment_made', 'payment.updated', 'subscription.updated']);
  assert.equal(ex.subscriptions[0].status, 'PAUSED');
});

// ------------------------------------------------------------------ engine endpoints
await test('engine endpoints need SIGNUP_KEY; ping does not', async () => {
  const env = mk();
  assert.equal((await get(env, '/api/signup/square-export?k=wrong')).status, 403);
  assert.equal((await get(env, '/api/signup/intakes')).status, 403);
  assert.equal((await W.handle(new Request(S + '/api/signup/intake-open', { method: 'POST', body: JSON.stringify({ k: 'x' }) }), env, NOW)).status, 403);
  const e2 = mk(); delete e2.SIGNUP_KEY;
  assert.equal((await get(e2, '/api/signup/square-export?k=')).status, 403, 'no key set = closed');
  assert.deepEqual(await (await get(env, '/api/signup/ping')).json(), { ok: true, webhook_ready: true, key_set: true });
});

await test('intake-open stores only the token hash (never the raw token) and refuses bad input', async () => {
  const env = mk();
  assert.equal((await api(env, '/api/signup/intake-open', { subscription_id: 'sub_FAKE1', token_sha: TOKEN, csrf: CSRF })).status, 400, 'raw token refused as a hash');
  const r = await (await open(env)).json();
  assert.equal(r.ok, true);
  const dump = JSON.stringify([...env.KV.m]);
  assert.ok(!dump.includes(TOKEN), 'raw token never stored');
  assert.ok(env.KV.m.has('in:' + sha(TOKEN)));
});

// ------------------------------------------------------------------ intake page
await test('intake page: unknown, malformed or unopened link -> closed page 404, noindex', async () => {
  const env = mk();
  for (const p of ['/intake/' + TOKEN, '/intake/short', '/intake/<script>', '/intake/']) {
    const r = await get(env, p); assert.equal(r.status, 404, p);
    assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.match(await r.text(), /This link is closed/);
  }
});

await test('intake page shows the fields, prefill, csrf, honeypot; Booked Out branded; no pay-ahead when unknown', async () => {
  const env = mk(); await open(env);
  const r = await get(env, '/intake/' + TOKEN);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const t = await r.text();
  for (const f of W.INTAKE_FIELDS) assert.match(t, new RegExp(`name="${f.name}"`), f.name);
  assert.match(t, /value="Smith Heating \(FAKE\)"/); assert.match(t, /value="mike@example.com"/);
  assert.match(t, new RegExp(`name="csrf" value="${CSRF}"`));
  assert.match(t, /name="bot_field"/); assert.match(t, /BOOKED OUT/); assert.match(t, /noindex,nofollow/);
  assert.doesNotMatch(t, /How do you want to pay/); assert.doesNotMatch(t, /payahead6/);
  assert.doesNotMatch(t, /\b(new|launch|founding)\b/i, 'no new/launch/founding');
  assert.doesNotMatch(t, /guarantee|promise|more jobs|double/i, 'no promised results');
});

await test('field list matches the engine onboarding.INTAKE_FIELDS (names, max_len, required)', async () => {
  const engine = [['shop',120,1],['owner_first',40,1],['email',120,1],['phone',20,1],['answer_hours',80,1],['service_area_zips',400,1],['services',600,1],
    ['never_offer',400,0],['emergency_number',20,0],['avg_job',12,0],['big_ticket_line',12,0],['who_decides',80,1],['who_calls_back',80,1],['calendar_shared',5,0],['software',60,0],['his_problem',160,0],['his_problem_cost',160,0]];
  assert.deepEqual(W.INTAKE_FIELDS.map((f) => [f.name, f.max_len, f.required ? 1 : 0]), engine);
});

await test('escaping: prefill and posted values never break out of the page', async () => {
  const env = mk(); await open(env, { prefill: { shop: '"><script>alert(1)</script>', owner_first: 'M', email: 'a@example.com' } });
  const t = await (await get(env, '/intake/' + TOKEN)).text();
  assert.ok(!t.includes('<script>alert'), 'escaped'); assert.match(t, /&lt;script&gt;/);
});

await test('submit: csrf checked, validation like validate_intake, then stored for the engine and the link goes dead', async () => {
  const env = mk(); await open(env);
  assert.equal((await post(env, TOKEN, { ...GOOD, csrf: 'wrong' })).status, 403);
  let r = await post(env, TOKEN, { ...GOOD, csrf: CSRF, email: 'nope', phone: '' });
  assert.equal(r.status, 400); const t = await r.text();
  assert.match(t, /the email looks wrong/); assert.match(t, /Business phone number is missing/); assert.match(t, /value="Smith Heating \(FAKE\)"/, 'keeps what he typed');
  r = await post(env, TOKEN, { ...GOOD, csrf: CSRF, services: 'x'.repeat(601) });
  assert.equal(r.status, 400); assert.match(await r.text(), /The work you do is too long/);
  r = await post(env, TOKEN, { ...GOOD, csrf: CSRF });
  assert.equal(r.status, 200); assert.match(await r.text(), /Thank you, Mike/);
  const list = await (await get(env, '/api/signup/intakes?k=' + KEY)).json();
  assert.equal(list.intakes.length, 1);
  const f = list.intakes[0];
  assert.equal(f.subscription_id, 'sub_FAKE1'); assert.equal(f.token_sha, sha(TOKEN)); assert.equal(f.csrf, CSRF);
  assert.equal(f.plan, 'monthly'); assert.equal(f.payahead, null); assert.equal(f.form.shop, 'Smith Heating (FAKE)');
  assert.equal(f.form.never_offer, '', 'every engine field present');
  assert.equal(Object.keys(f.form).length, 17);
  assert.ok(!JSON.stringify(f).includes(TOKEN), 'raw token not in the pull');
  // dead now
  assert.equal((await get(env, '/intake/' + TOKEN)).status, 404);
  assert.equal((await post(env, TOKEN, { ...GOOD, csrf: CSRF })).status, 404);
  // ack
  assert.equal((await (await api(env, '/api/signup/intake-ack', { subscription_id: 'sub_FAKE1' })).json()).ok, true);
  assert.equal((await (await get(env, '/api/signup/intakes?k=' + KEY)).json()).intakes.length, 0);
  assert.equal((await (await get(env, '/api/signup/intakes?all=1&k=' + KEY)).json()).intakes.length, 1);
});

await test('honeypot: quiet thank-you, nothing stored, link stays open', async () => {
  const env = mk(); await open(env);
  const r = await post(env, TOKEN, { ...GOOD, csrf: CSRF, bot_field: 'http://spam' });
  assert.equal(r.status, 200); assert.ok(![...env.KV.m.keys()].some((k) => k.startsWith('form:')));
  assert.equal((await get(env, '/intake/' + TOKEN)).status, 200);
});

await test('rate limit: 10 posts per IP per hour, then 429', async () => {
  const env = mk(); await open(env);
  for (let i = 0; i < 10; i++) assert.equal((await post(env, TOKEN, { ...GOOD, csrf: CSRF, email: 'bad' })).status, 400);
  assert.equal((await post(env, TOKEN, { ...GOOD, csrf: CSRF })).status, 429);
  assert.equal((await post(env, TOKEN, { ...GOOD, csrf: CSRF }, '198.51.100.1')).status, 200, 'another IP is fine');
});

await test('cancel or pause from Square closes the link; ACTIVE afterwards never reopens it', async () => {
  for (const st of ['CANCELED', 'DEACTIVATED', 'PAUSED']) {
    const env = mk(); await open(env);
    await hook(env, subEv('e1', 'ACTIVE', 1));
    assert.equal((await get(env, '/intake/' + TOKEN)).status, 200);
    await hook(env, subEv('e2', st, 2));
    assert.equal((await get(env, '/intake/' + TOKEN)).status, 404, st);
    assert.equal((await post(env, TOKEN, { ...GOOD, csrf: CSRF })).status, 404, st);
    await hook(env, subEv('e3', 'ACTIVE', 3));
    assert.equal((await get(env, '/intake/' + TOKEN)).status, 404, 'not reopened');
    assert.equal(JSON.parse(env.KV.m.get('in:' + sha(TOKEN))).status, W.STOP[st]);
    // the engine can't open a link for a sub Square shows stopped... unless Square later shows it active (then a live chat decided)
  }
  const env = mk(); await hook(env, subEv('e1', 'CANCELED', 1));
  assert.equal((await open(env)).status, 409, 'open refused while Square shows canceled');
});

await test('engine status push closes the link; a fresh token (set_email) replaces the old one', async () => {
  const env = mk(); await open(env);
  assert.equal((await (await api(env, '/api/signup/intake-status', { subscription_id: 'sub_FAKE1', status: 'paused' })).json()).ok, true);
  assert.equal((await get(env, '/intake/' + TOKEN)).status, 404);
  assert.equal((await api(env, '/api/signup/intake-status', { subscription_id: 'sub_FAKE1', status: 'awaiting_intake' })).status, 400, 'cannot reopen by status');
  const e2 = mk(); await open(e2);
  const T2 = 'ZyXwVuTsRqPoNmLkJiHgFeDc';
  await open(e2, { token_sha: sha(T2) });
  assert.equal((await get(e2, '/intake/' + TOKEN)).status, 404, 'old link dead');
  assert.equal((await get(e2, '/intake/' + T2)).status, 200);
});

// ------------------------------------------------------------------ pay-ahead
await test('pay-ahead: all 24 engine combos (pickpage.payahead_for) pass payaheadOk; only the 6 Core combos are offered (only Core has a link)', async () => {
  assert.equal(Object.keys(FIX).length, 24);
  for (const [k, pa] of Object.entries(FIX)) assert.equal(W.payaheadOk(pa), true, k);
  for (const [k, pa] of Object.entries(FIX)) assert.equal(W.payaheadOffered(pa), k.endsWith('|core'), k);
});

await test('pay-ahead fixtures carry the engine line word for word (two checked against the engine output)', async () => {
  assert.equal(FIX['waves_1_3|first_25|core'].line, "Or pay ahead: one charge of $2,485, taken today at checkout, covers your first 6 paid months, which start after your 30 free days; pay for 5, get 6, you save $497 (6 months at $497 every 30 days would be $2,982). It never repeats by itself: before the 6 paid months end we email you to choose pay ahead again, every 30 days at $497, or stop. If you don't answer, it goes to every 30 days at $497, with a reminder 7 days before the first charge. Cancel before your 30 free days end and you get the full $2,485 back.");
  assert.equal(FIX['wave_4|first_shop|core'].line, "Or pay ahead: one charge of $2,485, taken today at checkout, covers your first 6 paid months, which start after your 60 free days; pay for 5, get 6, you save $497 (6 months at $497 every 30 days would be $2,982). It never repeats by itself: before the 6 paid months end we email you to choose pay ahead again, every 30 days at $497, or stop. If you don't answer, it goes to every 30 days at $497, with a reminder 7 days before the first charge. Cancel before your 60 free days end and you get the full $2,485 back.");
});

await test('pay-ahead fails closed on any doubt (tampered prices, flat 6x, false "pay for 5", missing data)', async () => {
  const base = FIX['waves_1_3|first_25|core'];
  const bad = [
    null, undefined, {}, { ...base, plan: 'payahead12' }, { ...base, months: 5 },
    { ...base, price: 2982, saves: 0 },                                   // no saving
    { ...base, month_prices: [997, 997, 997, 997, 997, 997] },            // six_month_cost no longer matches
    { ...base, saves: 535 },                                               // an old wrong saving
    { ...base, pay_for_5: false },                                         // the line says "pay for 5", the flag does not
    { ...base, line: base.line.replaceAll('$2,485', '$2,000') },
    { ...base, free_days: 45 }, { ...base, monthly: 0 }, { ...base, price: '2485' },
    { ...base, month_prices: [497, 497, 497, 497, 497] }, { ...base, six_monthly: 5982 },
  ];
  for (const [i, pa] of bad.entries()) assert.equal(W.payaheadOk(pa), false, 'case ' + i);
});

await test('pay-ahead on the page: his own price, monthly checked by default, terms line; refused push stays hidden', async () => {
  const env = mk();
  const pa = FIX['waves_1_3|first_25|core'];
  assert.deepEqual(await (await open(env, { payahead: pa })).json(), { ok: true, payahead_shown: true, payahead_refused: false });
  const t = await (await get(env, '/intake/' + TOKEN)).text();
  assert.match(t, /How do you want to pay\?/);
  assert.match(t, /value="monthly" checked/); assert.doesNotMatch(t, /value="payahead6" checked/);
  assert.match(t, /\$2,485 covers your first 6 paid months, which start after your 30 free days \(pay for 5, get 6; you save \$497 next to paying every 30 days\)\./);
  assert.match(t, /If you pick 6 months ahead, we email you the secure Square pay-ahead link, and the one \$2,485 charge is taken when you pay it\. Until you pay it, you stay on every 30 days, as you signed up\./);
  assert.match(t, /Nothing is charged on this page, whichever you pick\./);
  assert.doesNotMatch(t, /taken today|at checkout|card on file is charged/, 'the intake page never charges');
  const e2 = mk();
  assert.deepEqual(await (await open(e2, { payahead: { ...pa, saves: 1035 } })).json(), { ok: true, payahead_shown: false, payahead_refused: true });
  assert.doesNotMatch(await (await get(e2, '/intake/' + TOKEN)).text(), /How do you want to pay/);
  for (const k of ['waves_1_3|first_25|ads', 'waves_1_3|full|metro_lock', 'wave_4|first_shop|complete']) {   // no pay-ahead link: hidden
    const e3 = mk();
    assert.deepEqual(await (await open(e3, { payahead: FIX[k] })).json(), { ok: true, payahead_shown: false, payahead_refused: true }, k);
    assert.doesNotMatch(await (await get(e3, '/intake/' + TOKEN)).text(), /How do you want to pay|payahead6/, k);
    assert.match(await (await post(e3, TOKEN, { ...GOOD, csrf: CSRF, plan: 'payahead6' })).text(), /not offered for your plan/, k);
  }
});

await test('pay-ahead submit: recorded with his numbers; refused when not offered', async () => {
  const env = mk(); await open(env, { payahead: FIX['wave_4|first_shop|core'] });
  const r = await post(env, TOKEN, { ...GOOD, csrf: CSRF, plan: 'payahead6' });
  assert.equal(r.status, 200);
  const f = (await (await get(env, '/api/signup/intakes?k=' + KEY)).json()).intakes[0];
  assert.equal(f.plan, 'payahead6');
  assert.deepEqual(f.payahead, { price: 2485, monthly: 497, six_month_cost: 2982, saves: 497, free_days: 60 });
  const e2 = mk(); await open(e2);                                   // no pay-ahead known
  const r2 = await post(e2, TOKEN, { ...GOOD, csrf: CSRF, plan: 'payahead6' });
  assert.equal(r2.status, 400); assert.match(await r2.text(), /not offered for your plan/);
  const r3 = await post(e2, TOKEN, { ...GOOD, csrf: CSRF, plan: 'weekly' });
  assert.equal(r3.status, 400);
  assert.ok(![...e2.KV.m.keys()].some((k) => k.startsWith('form:')));
});

await test('a used or closed token hash never reopens (check2 MUST, Dec 7)', async () => {
  const env = mk(); assert.equal((await open(env)).status, 200);
  assert.equal((await post(env, TOKEN, { ...GOOD, csrf: CSRF })).status, 200);          // form sent: intake_sent
  const again = await open(env);
  assert.equal(again.status, 409); assert.match(await again.text(), /never reopened/);
  const env2 = mk(); await open(env2);
  assert.equal((await api(env2, '/api/signup/intake-status', { subscription_id: 'sub_FAKE1', status: 'canceled' })).status, 200);
  assert.equal((await open(env2)).status, 409);
  const fresh = await api(env2, '/api/signup/intake-open', { subscription_id: 'sub_FAKE1', token_sha: sha('a-brand-new-token-0123456789'), csrf: CSRF });
  assert.equal(fresh.status, 200, 'a new token can still open a link');
});

await test('his own words: two optional boxes, kept word for word; blank still sends (Dec 26)', async () => {
  const env = mk(); await open(env);
  const page = await (await get(env, '/intake/' + TOKEN)).text();
  assert.match(page, /name="his_problem" type="text" maxlength="160" value="">/); assert.match(page, /name="his_problem_cost" type="text" maxlength="160" value="">/);
  assert.equal((await post(env, TOKEN, { ...GOOD, csrf: CSRF, his_problem: "I don\u2019t get to my quotes", his_problem_cost: 'about 3 jobs a month' })).status, 200);
  const f = JSON.parse(await env.KV.get('form:sub_FAKE1')).form;
  assert.equal(f.his_problem, 'I don\u2019t get to my quotes'); assert.equal(f.his_problem_cost, 'about 3 jobs a month');
  const e2 = mk(); await open(e2); assert.equal((await post(e2, TOKEN, { ...GOOD, csrf: CSRF })).status, 200);
  assert.equal(JSON.parse(await e2.KV.get('form:sub_FAKE1')).form.his_problem, '');
  const e3 = mk(); await open(e3); assert.equal((await post(e3, TOKEN, { ...GOOD, csrf: CSRF, his_problem: 'x'.repeat(161) })).status, 400);
});
await test('nothing in this worker calls out (no Square call, no charge)', async () => {
  assert.equal(fetches, 0);
  const src = fs.readFileSync(new URL('./bookedout-signup.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\bfetch\(/); assert.doesNotMatch(src, /connect\.squareup/);
  assert.doesNotMatch(src, /(sq0[a-z]{3}-|EAAA)[A-Za-z0-9_-]{10,}/, 'no Square token in code');
});

console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
