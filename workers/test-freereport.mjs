// Tests for workers/bookedout-freereport.js. Run: node workers/test-freereport.mjs
// No network: mock KV, mock fetch, fixed clock. Uses a clearly fake shop only.
import W0 from './bookedout-freereport.js';
import assert from 'node:assert/strict';
// BUNDLE=1 runs the same tests against the one-file dashboard bundle (node workers/build-freereport-bundle.mjs first).
const W = process.env.BUNDLE ? (await import('./dist/bookedout-freereport.bundle.js')).default : W0;

const T = W._t;
let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log('ok   ' + name); } catch (e) { fail++; console.log('FAIL ' + name + '\n     ' + (e && e.message)); }
}

function kv() {
  const m = new Map(), md = new Map();
  return {
    m,
    async get(k) { return m.has(k) ? m.get(k) : null; },
    async put(k, v, o) { m.set(k, String(v)); if (o && o.metadata) md.set(k, o.metadata); else md.delete(k); },
    async delete(k) { m.delete(k); md.delete(k); },
    // Like the real KV: sorted by name, at most 1,000 a page with a cursor.
    async list({ prefix, cursor }) {
      const all = [...m.keys()].filter((k) => k.startsWith(prefix)).sort(), a = Number(cursor || 0), page = all.slice(a, a + 1000);
      const keys = page.map((name) => (md.has(name) ? { name, metadata: md.get(name) } : { name }));
      return a + 1000 < all.length ? { keys, list_complete: false, cursor: String(a + 1000) } : { keys, list_complete: true };
    },
  };
}
// A fake fetch that records every call and answers like the lookup worker.
function fakeFetch(fixture) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    if (url === 'https://lookup.test/') {
      const b = JSON.parse(init.body);
      if (b.reviews_task_id) return new Response(JSON.stringify(fixture.reviews), { status: 200 });
      return new Response(JSON.stringify(fixture.google), { status: 200 });
    }
    return new Response('ok', { status: 200 });
  };
  f.calls = calls;
  return f;
}
const SHOP = {
  first_name: 'Testy', business_name: 'Test Shop Heating and Air (FAKE)', email: 'test@example.com',
  phone: '615 555 0123', town: 'Smyrna TN', trade: 'Heating and air', note: 'Old quotes going quiet.',
  revenue: '$500K to $1M', consent: false, elapsed_ms: 5000, page: '/hvac-free-look.html',
};
const post = (body) => new Request('https://getbookedoutsolutions.com/api/free-report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const at = (s) => new Date(s); // ISO with offset
const ct = (d) => T.chicagoText(d);
const FIX = {
  google: { has_google_profile: true, rating: 4.4, review_count: 61, rank_for_keyword: 7, reviews_pending: true, reviews_task_id: 'task-1',
    top3: [{ name: 'Fake Air One', rating: 4.8, review_count: 310 }, { name: 'Fake Air Two', rating: 4.7, review_count: 190 }, { name: 'Fake Air Three', rating: 4.9, review_count: 140 }] },
  reviews: { newest_review: { rating: 5, text: 'Great work \u2014 fast and fair \u{1F600}', date: 'Nov 10 2026' }, owner_reply_on_newest: false },
};
// Visible text only (tags, styles and attributes removed)
const visible = (html) => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ');
const DASH = /[\u2012-\u2015]/, EMOJI = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}]/u;

// ---------- validation ----------
await test('valid fake shop passes and phone is tidied', () => {
  const v = T.validate(SHOP);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.equal(v.clean.phone, '(615) 555-0123');
  assert.equal(v.clean.email, 'test@example.com');
});
await test('missing and bad fields give plain errors', () => {
  const v = T.validate({ ...SHOP, first_name: ' ', email: 'test@example', phone: '555-0123', town: '', trade: 'Roofing', revenue: 'Lots' });
  assert.equal(v.ok, false);
  for (const k of ['first_name', 'email', 'phone', 'town', 'trade', 'revenue']) assert.ok(v.errors[k], 'expected error for ' + k);
  assert.match(v.errors.email, /name@yourbusiness\.com/);
});
await test('phone with leading 1 ok, note over 1000 chars rejected', () => {
  assert.equal(T.validate({ ...SHOP, phone: '+1 (615) 555-0123' }).ok, true);
  assert.ok(T.validate({ ...SHOP, note: 'x'.repeat(1001) }).errors.note);
});

// ---------- submit: honeypot, 3-second check, rate limit ----------
await test('honeypot filled: quiet ok, nothing saved', async () => {
  const env = { KV: kv() };
  const r = await T.submit(post({ ...SHOP, bot_field: 'http://spam' }), env);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).id, null);
  assert.equal(env.KV.m.size, 0);
});
await test('under 3 seconds on the page is refused', async () => {
  const env = { KV: kv() };
  const r = await T.submit(post({ ...SHOP, elapsed_ms: 1200 }), env);
  assert.equal(r.status, 400);
  assert.equal(env.KV.m.size, 0);
});
await test('saves request with clock, then one per email per 10 minutes', async () => {
  const env = { KV: kv() };
  const now = at('2026-11-17T10:30:00-06:00');
  const r1 = await T.submit(post(SHOP), env, now);
  const j = await r1.json();
  assert.equal(j.saved, true);
  assert.match(j.id, /^fr-20261117-[a-z0-9]{6}$/);
  const rec = JSON.parse(env.KV.m.get('req:' + j.id));
  assert.equal(rec.status, 'new');
  assert.equal(rec.test, true);
  assert.equal(rec.due, at('2026-11-18T10:30:00-06:00').toISOString());
  assert.ok(env.KV.m.has('open:' + j.id));
  const r2 = await T.submit(post({ ...SHOP, email: 'TEST@example.com' }), env, now);
  assert.equal(r2.status, 429);
  assert.equal((await r2.json()).duplicate, true);
});

// ---------- the business-day clock ----------
const due = (s) => T.businessClock(at(s)).due.toISOString();
await test('Friday 4 pm -> Monday 4 pm', () => assert.equal(due('2026-11-20T16:00:00-06:00'), at('2026-11-23T16:00:00-06:00').toISOString()));
await test('Friday 6 pm -> counts from Monday 8 am -> Tuesday 8 am', () => {
  const c = T.businessClock(at('2026-11-20T18:00:00-06:00'));
  assert.equal(c.start.toISOString(), at('2026-11-23T08:00:00-06:00').toISOString());
  assert.equal(c.due.toISOString(), at('2026-11-24T08:00:00-06:00').toISOString());
  assert.equal(c.warn.toISOString(), at('2026-11-24T02:00:00-06:00').toISOString());
});
await test('Saturday -> Tuesday 8 am', () => assert.equal(due('2026-11-21T11:00:00-06:00'), at('2026-11-24T08:00:00-06:00').toISOString()));
await test('Thanksgiving eve 3 pm -> Friday 3 pm (skips Thanksgiving)', () => assert.equal(due('2026-11-25T15:00:00-06:00'), at('2026-11-27T15:00:00-06:00').toISOString()));
await test('Thanksgiving eve 6 pm -> Monday Nov 30 8 am', () => assert.equal(due('2026-11-25T18:00:00-06:00'), at('2026-11-30T08:00:00-06:00').toISOString()));
await test('On a holiday (Christmas 2026) -> Tuesday Dec 29 8 am', () => assert.equal(due('2026-12-25T10:00:00-06:00'), at('2026-12-29T08:00:00-06:00').toISOString()));
await test('Christmas Eve 2027 is observed: Thu Dec 23 2 pm -> Mon Dec 27 2 pm', () => assert.equal(due('2027-12-23T14:00:00-06:00'), at('2027-12-27T14:00:00-06:00').toISOString()));
await test('Before 8 am on a weekday counts from 8 am', () => assert.equal(due('2026-11-17T06:15:00-06:00'), at('2026-11-18T08:00:00-06:00').toISOString()));
await test('Exactly 5 pm counts as after hours', () => assert.equal(due('2026-11-17T17:00:00-06:00'), at('2026-11-19T08:00:00-06:00').toISOString()));
await test('Across the March 2027 clock change keeps the same clock time', () => assert.equal(due('2027-03-12T10:00:00-06:00'), at('2027-03-15T10:00:00-05:00').toISOString()));
await test('Federal holiday list 2026-2027 matches the calendar', () => {
  const want = ['2026-11-26', '2026-12-25', '2027-01-01', '2027-01-18', '2027-02-15', '2027-05-31', '2027-06-18', '2027-07-05',
    '2027-09-06', '2027-10-11', '2027-11-11', '2027-11-25', '2027-12-24'];
  for (const d of want) { const [y, m, dd] = d.split('-').map(Number); assert.equal(T.isBusinessDay(y, m, dd), false, d + ' should be a holiday'); }
  assert.ok(T.federalHolidays(2028).includes('2027-12-31'), 'New Year 2028 observed on Fri Dec 31 2027');
  assert.equal(T.isBusinessDay(2026, 11, 27), true, 'day after Thanksgiving is a business day');
});

// ---------- Dec 7 r3: the niche landing page slug reaches the lead record ----------
await test('niche slug from the niche page is kept on the lead; anything odd is dropped', async () => {
  assert.equal(T.validate({ ...SHOP, niche: 'plumbing-water-heaters' }).clean.niche, 'plumbing-water-heaters');
  assert.equal(T.validate({ ...SHOP, niche: 'HVAC-Commercial' }).clean.niche, 'hvac-commercial');
  for (const bad of ['', '<script>', 'plumbing', 'a-b-c-d-e-f', 'x'.repeat(60)]) assert.equal(T.validate({ ...SHOP, niche: bad }).clean.niche, '');
  const env = { KV: kv(), LOOKUP_URL: 'https://lookup.test/', LOOKUP_KEY: 'fake', STATUS_KEY: 'k'.repeat(32) };
  const j = await (await T.submit(post({ ...SHOP, email: 'niche@fakeshop-test.com', niche: 'electrical-panel-upgrades' }), env, at('2026-11-17T10:30:00-06:00'))).json();
  assert.equal(JSON.parse(env.KV.m.get('lead:' + j.id)).niche, 'electrical-panel-upgrades');
});
// ---------- LIVE off never sends to the owner ----------
await test('LIVE off (default): owner delivery is blocked and makes no call', async () => {
  const f = fakeFetch(FIX);
  for (const LIVE of [undefined, 'off', 'OFF', '', 'yes']) {
    const r = await T.deliverToOwner({ LIVE }, { email: 'test@example.com' }, f);
    assert.equal(r.sent, false); assert.equal(r.blocked, true);
  }
  assert.equal(f.calls.length, 0);
  assert.equal(T.isLive({ LIVE: 'on' }), true);
});
await test('Full run with LIVE off: only the lookup is called; clock trouble goes to the watch list, never an email', async () => {
  const env = { KV: kv(), LOOKUP_URL: 'https://lookup.test/', LOOKUP_KEY: 'fake', STATUS_KEY: 'k'.repeat(32) };
  const f = fakeFetch(FIX);
  const now = at('2026-11-17T10:30:00-06:00');
  const j = await (await T.submit(post({ ...SHOP, email: 'owner@fakeshop-test.com', business_name: 'Test Shop Heating and Air' }), env, now)).json();
  assert.ok(env.KV.m.has('lead:' + j.id), 'every lead is kept');
  assert.equal(JSON.parse(env.KV.m.get('lead:' + j.id)).business_name, 'Test Shop Heating and Air');
  await T.tick(env, at('2026-11-17T10:45:00-06:00'), f);
  assert.equal([...env.KV.m.keys()].filter((k) => k.startsWith('watch:')).length, 0, 'a built report is not a problem');
  await T.tick(env, at('2026-11-18T05:00:00-06:00'), f); // past 75%
  await T.tick(env, at('2026-11-18T10:31:00-06:00'), f); // overdue
  await T.tick(env, at('2026-11-18T11:00:00-06:00'), f); // nothing new
  for (const c of f.calls) assert.equal(c.url, 'https://lookup.test/', 'unexpected call to ' + c.url);
  const watch = [...env.KV.m.entries()].filter(([k]) => k.startsWith('watch:')).map(([, v]) => JSON.parse(v));
  assert.equal(watch.length, 2, '75% + overdue, once each');
  assert.deepEqual(watch.map((w) => w.level).sort(), ['problem', 'warn']);
  const over = watch.find((w) => w.level === 'problem');
  assert.match(over.subject, /OVERDUE/); assert.equal(over.id, j.id);
  assert.match(over.message, /Still pending: 3 ChatGPT and Gemini test, 4 Booking test, 5 Main category/);
  assert.match(over.message, /Nothing has been sent to this business/);
  const st = await (await W.fetch(new Request('https://x/api/free-report/status?k=' + env.STATUS_KEY), env, {})).json();
  assert.equal(st.problems, 1); assert.equal(st.watch.length, 2);
  const rec = JSON.parse(env.KV.m.get('req:' + j.id));
  assert.equal(rec.status, 'built');
  assert.equal(f.calls.filter((c) => c.url === 'https://lookup.test/').length, 2, 'one profile call and one reviews call');
});
await test('Fake shops never use the paid lookup; mark-sent stops the clock', async () => {
  const env = { KV: kv(), LOOKUP_URL: 'https://lookup.test/', LOOKUP_KEY: 'fake', STATUS_KEY: 'k'.repeat(32) };
  const f = fakeFetch(FIX);
  const j = await (await T.submit(post(SHOP), env, at('2026-11-17T10:30:00-06:00'))).json();
  await T.tick(env, at('2026-11-17T10:45:00-06:00'), f);
  assert.equal(f.calls.filter((c) => c.url === 'https://lookup.test/').length, 0);
  const bad = await W.fetch(new Request('https://x/api/free-report/mark-sent', { method: 'POST', body: JSON.stringify({ id: j.id, k: 'nope' }) }), env, {});
  assert.equal(bad.status, 403);
  const ok = await W.fetch(new Request('https://x/api/free-report/mark-sent', { method: 'POST', body: JSON.stringify({ id: j.id, k: env.STATUS_KEY }) }), env, {});
  assert.equal((await ok.json()).status, 'sent');
  await T.tick(env, at('2026-11-18T12:00:00-06:00'), f);
  assert.equal(f.calls.length, 0, 'no outside calls at all for a fake shop');
  assert.equal([...env.KV.m.keys()].filter((k) => k.startsWith('watch:')).length, 0, 'no overdue after sent');
  const st = await (await W.fetch(new Request('https://x/api/free-report/status?k=' + env.STATUS_KEY), env, {})).json();
  assert.equal(st.count, 0);
});

await test('Form test close guard: test_only closes a TEST entry as closed_test and refuses a real one', async () => {
  const env = { KV: kv(), STATUS_KEY: 'k'.repeat(32) };
  const fake = await (await T.submit(post({ ...SHOP, business_name: '(FAKE) Booked Out weekly form test 2026-11-24', email: 'formtest-20261124-1@example.com' }), env, at('2026-11-24T10:00:00-06:00'))).json();
  const real = await (await T.submit(post({ ...SHOP, business_name: 'Real Shop Heating', email: 'owner@realshop-test.com' }), env, at('2026-11-24T10:01:00-06:00'))).json();
  const close = (id) => W.fetch(new Request('https://x/api/free-report/mark-sent', { method: 'POST', body: JSON.stringify({ id, k: env.STATUS_KEY, test_only: true }) }), env, {});
  const r1 = await close(fake.id);
  assert.equal(r1.status, 200); assert.equal((await r1.json()).status, 'closed_test');
  const recF = JSON.parse(env.KV.m.get('req:' + fake.id));
  assert.equal(recF.status, 'closed_test'); assert.equal(recF.sent, undefined, 'a closed test is never counted as sent');
  assert.equal(env.KV.m.has('open:' + fake.id), false);
  const r2 = await close(real.id);
  assert.equal(r2.status, 409);
  const recR = JSON.parse(env.KV.m.get('req:' + real.id));
  assert.equal(recR.status, 'new'); assert.equal(env.KV.m.has('open:' + real.id), true, 'the real request stays open');
  const st = await (await W.fetch(new Request('https://x/api/free-report/status?k=' + env.STATUS_KEY), env, {})).json();
  assert.deepEqual(st.open.map((o) => o.id), [real.id]);
});

// ---------- the report ----------
const base = { id: 'fr-20261117-abc123', token: 'a'.repeat(48), first_name: 'Testy', business_name: 'Test Shop Heating and Air (FAKE)',
  email: 'test@example.com', town: 'Smyrna TN', trade: 'Heating and air', revenue: '', received: '2026-11-17T16:30:00.000Z', sections: {} };
await test('Report without lookup data: Google parts pending, not complete', () => {
  const r = T.renderReport(base);
  assert.equal(r.complete, false);
  assert.deepEqual(r.pending, ['1 Google', '2 Newest review', '3 ChatGPT and Gemini test', '4 Booking test', '5 Main category']);
  assert.match(r.html, /Your free report for Test Shop Heating and Air \(FAKE\)/);
  assert.match(r.html, /Start your free 30 days/);
  assert.match(r.html, /price-hvac\.html/);
  assert.match(r.html, /If you pay every 30 days, nothing is charged for 30 days\. Cancel any time with one reply\./);
  assert.match(r.html, /noindex/);
  assert.doesNotMatch(r.html, /marketing budget/i);
});
await test('Report with lookup data (fixture): stars, rank, top 3, gap, newest review', () => {
  const g = { ...FIX.google, keyword: 'hvac Smyrna' };
  const r = T.renderReport({ ...base, sections: { google: g, reviews: FIX.reviews } });
  assert.deepEqual(r.pending, ['3 ChatGPT and Gemini test', '4 Booking test', '5 Main category']);
  for (const s of ['4.4 out of 5', 'Number 7', 'Fake Air One', '310 reviews', 'they average 213 reviews; you have 61', 'Not yet', 'hvac Smyrna'])
    assert.ok(r.html.includes(s.replace(/"/g, '&quot;')), 'missing: ' + s);
});
await test('No Google profile: the no-listing line, never a rank line', () => {
  const r = T.renderReport({ ...base, sections: { google: { has_google_profile: false } } });
  assert.match(r.html, /could not find a Google Business Profile/);
  assert.doesNotMatch(r.html, /Where you show for/);
  assert.doesNotMatch(r.html, /Number \d/);
  assert.match(r.html, /Set up your free Google Business Profile/);
});
await test('Complete report when every section is filled; other trades link to the free report page', () => {
  const r = T.renderReport({ ...base, trade: 'Electrical', sections: {
    google: { ...FIX.google, keyword: 'electrician Smyrna' }, reviews: FIX.reviews,
    ai: { question: 'Who is the best electrician in Smyrna?', chatgpt: { named: false }, gemini: { named: true, correct: false } },
    booking: { score: 6, fixes: ['Put the phone number at the top.', 'Make the quote button bigger.', 'Cut the form to 4 fields.'] },
    category: { main_category: 'Electrician', big_job: 'panel upgrades', match: true } } });
  assert.equal(r.complete, true);
  assert.match(r.html, /price-electrical\.html/);
  assert.match(r.html, /6<\/b> out of 10/);
  assert.match(T.renderReport({ ...base, trade: 'Something else' }).html, /getbookedoutsolutions\.com\/free-look\.html/);
});
await test('Budget line math for each range, absent when not given', () => {
  const want = {
    'Under $250K': "for you that's up to about $1,667 a month.",
    '$250K to $500K': "for you that's about $1,250 to $3,333 a month.",
    '$500K to $1M': "for you that's about $2,500 to $6,667 a month.",
    '$1M to $3M': "for you that's about $5,000 to $20,000 a month.",
    'Over $3M': "for you that's about $15,000 a month or more.",
  };
  for (const [k, v] of Object.entries(want)) {
    const line = T.budgetLine(k);
    assert.ok(line.startsWith('Shops your size spend 6 to 8% of revenue to grow; '), k);
    assert.ok(line.includes(v), k + ' -> ' + line);
    assert.ok(line.endsWith('Core is $497 every 30 days.'));
    assert.ok(T.renderReport({ ...base, revenue: k }).html.includes(v.replace(/'/g, '&#39;')), 'in report: ' + k);
  }
  assert.equal(T.budgetLine('Rather not say'), '');
  assert.equal(T.budgetLine(''), '');
  assert.doesNotMatch(T.renderReport({ ...base, revenue: 'Rather not say' }).html, /Shops your size/);
});
await test('No long dashes or emojis in any rendered visitor text (even from review text)', () => {
  const variants = [base, { ...base, revenue: 'Over $3M', sections: { google: { ...FIX.google, keyword: 'hvac Smyrna' }, reviews: FIX.reviews } },
    { ...base, sections: { google: { has_google_profile: false } } }];
  for (const v of variants) {
    const txt = visible(T.renderReport(v).html);
    assert.doesNotMatch(txt, DASH); assert.doesNotMatch(txt, EMOJI);
    assert.doesNotMatch(txt.split('\n')[0], /\bAI\b/);
  }
  assert.doesNotMatch(T.renderReport(base).html.match(/<h1>.*?<\/h1>/)[0], /\bAI\b/);
});
// ---------- B7 order by trade kind, B6 honest line (Dec 13) ----------
const FULL = { google: { ...FIX.google, keyword: 'hvac Smyrna' }, reviews: FIX.reviews,
  ai: { question: 'Who is the best hvac company in Smyrna?', chatgpt: { named: false }, gemini: { named: true } },
  booking: { score: 6, fixes: ['Put the phone number at the top.'] }, category: { main_category: 'HVAC contractor', match: true } };
const H2 = { google: 'What we found on Google', reviews: 'Your newest review, and whether it got a reply', ai: 'The ChatGPT and Gemini 2-minute test',
  booking: 'Booking test from a phone', category: 'Your Google main category and the big job you want' };
const heads = (html) => [...html.matchAll(/<h2><span class="num">(\d+)<\/span>(.*?)<\/h2>/g)].map((m) => [+m[1], m[2].replace(/&#39;/g, "'")]);
const OLD = ['google', 'reviews', 'ai', 'booking', 'category'].map((k) => H2[k]);
await test('B7: tradeKind sorts demand, visual and unknown trades', () => {
  for (const tr of ['Heating and air', 'Plumbing', 'Electrical']) assert.equal(T.tradeKind({ trade: tr }), 'demand', tr);
  for (const ni of ['hvac-ductless', 'plumbing-water-heaters', 'electrical-generators', 'roofing-storm', 'water-damage', 'garage-door-repair', 'pest-control', 'locksmith-auto', 'towing-heavy'])
    assert.equal(T.tradeKind({ trade: 'Something else', niche: ni }), 'demand', ni);
  for (const ni of ['cabinets-kitchen', 'windows-doors', 'pools-install', 'landscaping-design', 'remodeling-kitchen', 'painting-exterior', 'decks-fencing', 'flooring-hardwood', 'countertops-quartz'])
    assert.equal(T.tradeKind({ trade: 'Something else', niche: ni }), 'visual', ni);
  assert.equal(T.tradeKind({ trade: 'Something else' }), 'unknown');
  assert.equal(T.tradeKind({ trade: 'Something else', niche: 'mystery-trade' }), 'unknown');
  assert.equal(T.tradeKind({}), 'unknown');
  assert.equal(T.tradeKind({ trade: 'Something else', niche: 'carpet-cleaning' }), 'unknown', 'no partial-word match (carpet is not a listed trade)');
});
await test('B7: demand trade shows Google, newest review and the booking test first', () => {
  const r = T.renderReport({ ...base, trade: 'Plumbing', sections: FULL });
  const h = heads(r.html);
  assert.deepEqual(h.slice(0, 5).map((x) => x[1]), ['google', 'reviews', 'booking', 'ai', 'category'].map((k) => H2[k]));
  assert.deepEqual(h.map((x) => x[0]), h.map((_, i) => i + 1), 'numbers run 1, 2, 3 in the shown order');
  assert.equal(r.complete, true);
});
await test('B7: visual trade shows the website (booking) check first', () => {
  const r = T.renderReport({ ...base, trade: 'Something else', niche: 'cabinets-kitchen', sections: FULL });
  assert.deepEqual(heads(r.html).slice(0, 5).map((x) => x[1]), ['booking', 'google', 'reviews', 'ai', 'category'].map((k) => H2[k]));
});
await test('B7: unknown trade keeps the old order; pending list and content are unchanged by the order', () => {
  const r = T.renderReport({ ...base, trade: 'Something else', sections: FULL });
  assert.deepEqual(heads(r.html).slice(0, 5).map((x) => x[1]), OLD);
  const strip = (html) => html.match(/<section class="rsec">[\s\S]*?<\/section>/g).map((x) => x.replace(/<span class="num">\d+<\/span>/, '')).sort();
  const a = T.renderReport({ ...base, trade: 'Something else', sections: FULL }).html, b = T.renderReport({ ...base, trade: 'Something else', niche: 'pools-install', sections: FULL }).html;
  assert.deepEqual(strip(a), strip(b), 'same sections, same words, only the order and numbers differ');
  const p = T.renderReport({ ...base, trade: 'Something else', niche: 'pools-install' });
  assert.deepEqual(p.pending, ['1 Google', '2 Newest review', '3 ChatGPT and Gemini test', '4 Booking test', '5 Main category']);
  const tail = (html) => heads(html).slice(5).map((x) => x[1]);
  assert.deepEqual(tail(a), tail(b), 'budget, fixes and next step stay at the bottom');
});
await test('B6: the honest line shows exactly once, word for word, above the first section', () => {
  const line = "We can't promise rankings or jobs. Here's exactly what we found and what we'd fix.";
  assert.equal(T.HONEST_LINE, line);
  for (const v of [base, { ...base, sections: FULL }, { ...base, trade: 'Plumbing', sections: FULL }, { ...base, trade: 'Something else', niche: 'decks-fencing', sections: FULL },
    { ...base, sections: { google: { has_google_profile: false } } }]) {
    const html = T.renderReport(v).html;
    assert.equal(html.split(line).length - 1, 1, 'exactly once');
    assert.ok(html.indexOf(line) < html.indexOf('<section class="rsec">'), 'above the first section');
    assert.ok(html.indexOf(line) > html.indexOf('class="lead"'), 'after the header line');
    assert.doesNotMatch(visible(html), DASH);
  }
});
await test('Report page served with noindex, no-store and no-referrer', async () => {
  const env = { KV: kv() };
  const f = fakeFetch(FIX);
  const j = await (await T.submit(post(SHOP), env, at('2026-11-17T10:30:00-06:00'))).json();
  await T.tick(env, at('2026-11-17T10:45:00-06:00'), f);
  const rec = JSON.parse(env.KV.m.get('req:' + j.id));
  const r = await W.fetch(new Request(`https://getbookedoutsolutions.com/r/${rec.token}/`), env, {});
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  assert.equal((await W.fetch(new Request(`https://getbookedoutsolutions.com/r/${'b'.repeat(48)}/`), env, {})).status, 404);
});
await test('Bigger shops are flagged for the Booker call now option (status list and watch text)', async () => {
  const env = { KV: kv(), STATUS_KEY: 'k'.repeat(32) };
  const f = fakeFetch(FIX);
  await T.submit(post({ ...SHOP, revenue: '$1M to $3M' }), env, at('2026-11-17T10:30:00-06:00'));
  await T.tick(env, at('2026-11-17T10:45:00-06:00'), f);
  const st = await (await W.fetch(new Request('https://x/api/free-report/status?k=' + env.STATUS_KEY), env, {})).json();
  assert.equal(st.open[0].big_shop, true); assert.equal(st.open[0].test, true);
  await T.tick(env, at('2026-11-18T10:31:00-06:00'), f);
  const w = [...env.KV.m.entries()].filter(([k]) => k.startsWith('watch:')).map(([, v]) => JSON.parse(v)).find((x) => x.level === 'test');
  const st2 = await (await W.fetch(new Request('https://x/api/free-report/status?k=' + env.STATUS_KEY), env, {})).json();
  assert.equal(st2.problems, 0, 'fake TEST shops never count as problems');
  assert.match(w.message, /FLAG: Booker call now option first/);
  assert.match(w.message, /TEST request/);
  assert.equal(f.calls.length, 0);
});

// ---------- the 2-agent check and the automatic send (Nov 16 4:46 pm: no check by Rickey) ----------
const KEY = 'k'.repeat(32);
const REAL = { ...SHOP, email: 'owner@fakeshop-test.com', business_name: 'Test Shop Heating and Air' }; // not a TEST marker, so it can "send" in tests
const FILLS = {
  google: { ...FIX.google, keyword: 'hvac Smyrna' }, reviews: FIX.reviews,
  ai: { question: 'Who is the best heating and air company in Smyrna?', chatgpt: { named: false }, gemini: { named: true, correct: true } },
  booking: { score: 6, fixes: ['Put the phone number at the top.', 'Make the quote button bigger.', 'Cut the form to 4 fields.'] },
  category: { main_category: 'HVAC contractor', big_job: 'new systems', match: true },
};
const call = (env, path, body) => W.fetch(new Request('https://x' + path, body ? { method: 'POST', body: JSON.stringify(body) } : {}), env, {});
// a full fake that also answers the Gmail token and send calls and the Resend call
function sendFetch(opts = {}) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    if (url === 'https://oauth2.googleapis.com/token') return new Response(JSON.stringify({ access_token: 'tok' }), { status: opts.tokenStatus || 200 });
    if (url === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send') return new Response(JSON.stringify({ id: 'gm-1' }), { status: opts.sendStatus || 200 });
    if (url === 'https://api.resend.com/emails') return new Response(JSON.stringify({ id: 're-1' }), { status: 200 });
    return new Response('ok', { status: 200 });
  };
  f.calls = calls;
  return f;
}
const GMAIL = { SEND_ROUTE: 'gmail', GMAIL_CLIENT_ID: 'id', GMAIL_CLIENT_SECRET: 'sec', GMAIL_REFRESH_TOKEN: 'ref' };
// a built, complete report for a non-test shop
async function ready(extra = {}, shop = REAL) {
  const env = { KV: kv(), STATUS_KEY: KEY, ...extra };
  const j = await (await T.submit(post(shop), env, at('2026-11-17T10:30:00-06:00'))).json();
  await T.tick(env, at('2026-11-17T10:45:00-06:00'), sendFetch());
  for (const [section, data] of Object.entries(FILLS)) await call(env, '/api/free-report/fill', { id: j.id, k: KEY, section, data });
  const rec = () => JSON.parse(env.KV.m.get('req:' + j.id));
  return { env, id: j.id, rec };
}
const mark = (env, id, checker, agent, result, hash, notes) => T.check(new Request('https://x/', { method: 'POST', body: JSON.stringify({ id, k: KEY, checker, agent, result, hash, notes }) }), env, at('2026-11-17T11:00:00-06:00'), env._f);
const watchOf = (env) => [...env.KV.m.entries()].filter(([k]) => k.startsWith('watch:')).map(([, v]) => JSON.parse(v));

await test('Review list needs the key and shows a complete report waiting for checker 1, with the lookup data', async () => {
  const { env, id, rec } = await ready();
  assert.equal((await call(env, '/api/free-report/review?k=nope')).status, 403);
  const r = await (await call(env, '/api/free-report/review?k=' + KEY)).json();
  assert.equal(r.count, 1);
  const w = r.waiting[0];
  assert.equal(w.id, id); assert.equal(w.complete, true); assert.equal(w.needs, 'checker 1');
  assert.equal(w.hash, rec().hash); assert.match(w.hash, /^[a-f0-9]{32}$/);
  assert.equal(w.sections.google.review_count, 61, 'lookup data is there to trace facts');
  assert.equal(w.business_name, 'Test Shop Heating and Air'); assert.equal(w.first_name, 'Testy');
});
await test('Check rules: no pass on pending sections, checker 1 first, two different agents, current version only', async () => {
  const env = { KV: kv(), STATUS_KEY: KEY };
  const j = await (await T.submit(post(REAL), env, at('2026-11-17T10:30:00-06:00'))).json();
  await T.tick(env, at('2026-11-17T10:45:00-06:00'), sendFetch());
  const h0 = JSON.parse(env.KV.m.get('req:' + j.id)).hash;
  assert.equal((await mark(env, j.id, 1, 'checker-a', 'pass', h0)).status, 409, 'pending sections cannot pass');
  const { env: e2, id, rec } = await ready();
  const h = rec().hash;
  assert.equal((await mark(e2, id, 2, 'checker-b', 'pass', h)).status, 409, 'checker 1 must pass first');
  assert.equal((await mark(e2, id, 1, 'checker-a', 'pass', 'f'.repeat(32))).status, 409, 'old version');
  assert.equal((await mark(e2, id, 1, 'checker-a', 'pass', h)).status, 200);
  assert.equal((await mark(e2, id, 2, 'checker-a', 'pass', h)).status, 409, 'same agent twice');
  assert.equal(rec().status, 'built');
  const bad = await T.check(new Request('https://x/', { method: 'POST', body: JSON.stringify({ id, k: 'nope', checker: 2, agent: 'b', result: 'pass', hash: h }) }), e2);
  assert.equal(bad.status, 403);
});
await test('Two passes with LIVE off: status checked, nothing sent, no outside call, no email to anyone', async () => {
  const f = sendFetch();
  const { env, id, rec } = await ready({ ...GMAIL, _f: f });
  const h = rec().hash;
  await mark(env, id, 1, 'checker-a', 'pass', h);
  const r = await (await mark(env, id, 2, 'checker-b', 'pass', h)).json();
  assert.equal(r.status, 'checked'); assert.equal(r.sent, false); assert.match(r.blocked, /LIVE is off/);
  await T.tick(env, at('2026-11-17T11:15:00-06:00'), f);
  assert.equal(f.calls.length, 0, 'no calls at all');
  assert.equal(rec().status, 'checked'); assert.ok(env.KV.m.has('open:' + id));
  assert.equal(watchOf(env).length, 0);
});
await test('Two passes with LIVE on (Gmail route): the owner gets one plain email with his report link, clock stops', async () => {
  const f = sendFetch();
  const { env, id, rec } = await ready({ ...GMAIL, LIVE: 'on', _f: f });
  const h = rec().hash;
  await mark(env, id, 1, 'checker-a', 'pass', h);
  assert.equal(f.calls.length, 0, 'one pass never sends');
  const r = await (await mark(env, id, 2, 'checker-b', 'pass', h)).json();
  assert.equal(r.sent, true); assert.equal(rec().status, 'sent'); assert.equal(rec().sent_by, 'auto'); assert.equal(rec().send_route, 'gmail');
  assert.ok(!env.KV.m.has('open:' + id));
  assert.deepEqual(f.calls.map((c) => c.url), ['https://oauth2.googleapis.com/token', 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send']);
  const raw = JSON.parse(f.calls[1].init.body).raw.replace(/-/g, '+').replace(/_/g, '/');
  const msg = Buffer.from(raw, 'base64').toString('utf8');
  assert.match(msg, /^From: Rickey Hallor <rickey@getbookedoutsolutions\.com>\r\nTo: owner@fakeshop-test\.com\r\nSubject: Your free report for Test Shop Heating and Air\r\n/);
  const body = Buffer.from(msg.split('\r\n\r\n')[1], 'base64').toString('utf8');
  assert.ok(body.includes(`https://getbookedoutsolutions.com/r/${rec().token}/`));
  assert.match(body, /^Hi Testy,/); assert.match(body, /P\.O\. Box 1166, Smyrna, TN 37167/); assert.match(body, /Reply "stop"/);
  assert.doesNotMatch(body, DASH); assert.doesNotMatch(body, EMOJI); assert.doesNotMatch(body, /\bAI\b|guarantee|rank #|more jobs|more calls/i);
  await T.tick(env, at('2026-11-18T12:00:00-06:00'), f);
  assert.equal(f.calls.length, 2, 'sent once only, no overdue after');
  assert.equal(watchOf(env).length, 0);
});
await test('A change after the checks clears both marks; the new version needs both checks again', async () => {
  const f = sendFetch();
  const { env, id, rec } = await ready({ ...GMAIL, _f: f });
  const h = rec().hash;
  await mark(env, id, 1, 'checker-a', 'pass', h); await mark(env, id, 2, 'checker-b', 'pass', h);
  assert.equal(rec().status, 'checked');
  await call(env, '/api/free-report/fill', { id, k: KEY, section: 'booking', data: { score: 7, fixes: ['Put the phone number at the top.'] } });
  assert.equal(rec().status, 'built'); assert.notEqual(rec().hash, h); assert.deepEqual(rec().checks, {});
  env.LIVE = 'on';
  await T.tick(env, at('2026-11-17T11:30:00-06:00'), f);
  assert.equal(f.calls.length, 0, 'never sent on old marks');
});
await test('A failed check holds the report and puts it on the watch list; the fix sends it back for both checks', async () => {
  const { env, id, rec } = await ready();
  const h = rec().hash;
  await mark(env, id, 1, 'checker-a', 'pass', h);
  const r = await (await mark(env, id, 2, 'checker-b', 'fail', h, 'Booking score not in the lookup data')).json();
  assert.equal(r.status, 'held');
  const w = watchOf(env);
  assert.equal(w.length, 1); assert.equal(w[0].level, 'problem'); assert.equal(w[0].id, id);
  assert.match(w[0].message, /Booking score not in the lookup data/);
  const st = await (await call(env, '/api/free-report/status?k=' + KEY)).json();
  assert.equal(st.problems, 1); assert.equal(st.open[0].status, 'held');
  await call(env, '/api/free-report/fill', { id, k: KEY, section: 'booking', data: { score: 5, fixes: ['Put the phone number at the top.'] } });
  assert.equal(rec().status, 'built');
  const rv = await (await call(env, '/api/free-report/review?k=' + KEY)).json();
  assert.equal(rv.waiting[0].needs, 'checker 1');
});
await test('A failed send goes to the watch list (not to Rickey) and is tried again on the next run', async () => {
  const f = sendFetch({ sendStatus: 500 });
  const { env, id, rec } = await ready({ ...GMAIL, LIVE: 'on', _f: f });
  const h = rec().hash;
  await mark(env, id, 1, 'checker-a', 'pass', h);
  const r = await (await mark(env, id, 2, 'checker-b', 'pass', h)).json();
  assert.equal(r.sent, false); assert.equal(rec().status, 'checked'); assert.equal(rec().send_fails, 1);
  const w = watchOf(env);
  assert.equal(w.length, 1); assert.equal(w[0].level, 'problem'); assert.match(w[0].subject, /send failed/);
  const ok = sendFetch();
  await T.tick(env, at('2026-11-17T11:15:00-06:00'), ok);
  assert.equal(rec().status, 'sent');
  for (const c of [...f.calls, ...ok.calls]) assert.ok(!/getbookedoutsolutions\.com/.test(c.url), 'no email or form post to us');
});
await test('Fake TEST shops are never sent, even with LIVE on and two passes', async () => {
  const f = sendFetch();
  const { env, id, rec } = await ready({ ...GMAIL, LIVE: 'on', _f: f }, SHOP);
  const h = rec().hash;
  await mark(env, id, 1, 'checker-a', 'pass', h); await mark(env, id, 2, 'checker-b', 'pass', h);
  await T.tick(env, at('2026-11-17T11:15:00-06:00'), f);
  assert.equal(f.calls.length, 0); assert.equal(rec().status, 'checked');
  assert.match(T.sendBlock({ LIVE: 'on' }, rec()), /TEST/);
});
await test('Send routes: Resend works, a route with no settings fails softly, an unknown route is refused', async () => {
  const f = sendFetch();
  const m = T.ownerEmail({}, { first_name: 'Testy', business_name: 'Test Shop\r\nBcc: x@y.com', email: 'owner@fakeshop-test.com', token: 'a'.repeat(48) });
  assert.doesNotMatch(T.mime(m), /\r\nBcc:/, 'no header injection from the business name');
  const r1 = await T.sendMail({ LIVE: 'on', SEND_ROUTE: 'resend', RESEND_KEY: 'x' }, m, f);
  assert.equal(r1.ok, true); assert.equal(f.calls[0].url, 'https://api.resend.com/emails');
  assert.equal(JSON.parse(f.calls[0].init.body).to[0], 'owner@fakeshop-test.com');
  assert.deepEqual(await T.sendMail({ LIVE: 'on', SEND_ROUTE: 'gmail' }, m, f), { ok: false, route: 'gmail', error: 'gmail route not set up' });
  assert.equal((await T.sendMail({ LIVE: 'on', SEND_ROUTE: 'cloudflare' }, m, f)).error, 'cloudflare route not set up');
  const sent = [];
  assert.equal((await T.sendMail({ LIVE: 'on', SEND_ROUTE: 'cloudflare', EMAIL: { send: async (x) => { sent.push(x); return { messageId: 'cf-1' }; } } }, m, f)).id, 'cf-1');
  assert.equal(sent[0].to, 'owner@fakeshop-test.com');
  assert.equal((await T.sendMail({ LIVE: 'on', SEND_ROUTE: 'smtp' }, m, f)).error, 'unknown SEND_ROUTE');
  const off = await T.sendMail({ SEND_ROUTE: 'resend', RESEND_KEY: 'x' }, m, f);
  assert.equal(off.ok, false, 'with LIVE off even a direct sendMail call is blocked'); assert.match(off.error, /blocked outbound/);
});

await test('A pile of old requests never stops a new one: it is built on the next run, and old ones still take turns', async () => {
  for (const size of [250, 401, 1300]) {
    const env = { KV: kv(), STATUS_KEY: 'k' }, now = at('2026-11-17T10:30:00-06:00');
    for (let i = 0; i < size; i++) { // built, unsent, far from due, listed before today's by name
      const id = 'fr-20261101-' + String(i).padStart(6, '0');
      await env.KV.put('open:' + id, '1');
      await env.KV.put('req:' + id, JSON.stringify({ id, token: 'a'.repeat(48), status: 'built', alerts: {}, sections: {}, pending: [], business_name: 'Old Shop',
        received: now.toISOString(), warn: '2026-11-17T15:00:00Z', due: '2026-11-17T15:30:00Z', test: true }));
    }
    const { id } = await (await T.submit(post({ ...SHOP, email: 'late@fakeshop-test.com' }), env, now)).json();
    await T.tick(env, now, fakeFetch({}));
    assert.equal(JSON.parse(await env.KV.get('req:' + id)).status, 'built', 'built on the first run with ' + size + ' old ones');
    for (let i = 1; i <= Math.ceil(size / 200) + 1; i++) await T.tick(env, new Date(now.getTime() + i * 900000), fakeFetch({}));
    const missed = [...env.KV.m.keys()].filter((k) => k.startsWith('req:fr-20261101')).filter((k) => !JSON.parse(env.KV.m.get(k)).alerts.overdue);
    assert.equal(missed.length, 0, 'every old one got its overdue alert with ' + size);
  }
});
await test('One visitor can send 10 requests a day; others and visitors with no IP are not affected; the IP itself is never saved', async () => {
  const env = { KV: kv(), STATUS_KEY: 'k' }, now = at('2026-11-17T10:30:00-06:00');
  const from = (n, ip) => { const r = post({ ...SHOP, email: `v${n}@fakeshop-test.com` }); if (ip) r.headers.set('x-bo-client-ip', ip); return r; };
  for (let i = 0; i < 10; i++) assert.equal((await T.submit(from(i, '203.0.113.7'), env, now)).status, 200);
  assert.equal((await T.submit(from(10, '203.0.113.7'), env, now)).status, 429);
  assert.equal((await T.submit(from(11, '203.0.113.8'), env, now)).status, 200);
  for (let i = 20; i < 35; i++) assert.equal((await T.submit(from(i), env, now)).status, 200);
  assert.equal((await T.submit(from(40, '203.0.113.7'), env, at('2026-11-18T10:30:00-06:00'))).status, 200, 'open again the next day');
  assert.ok(![...env.KV.m.entries()].some(([k, v]) => (k + v).includes('203.0.113')));
  // Calling the worker directly with a made-up visitor header does not get around it.
  const env2 = { KV: kv(), STATUS_KEY: 'k' }; let ok = 0;
  for (let i = 0; i < 25; i++) { const r = from(i, '198.51.100.' + i); r.headers.set('cf-connecting-ip', '192.0.2.9'); if ((await T.submit(r, env2, now)).status === 200) ok++; }
  assert.equal(ok, 10);
  // Through the front door every visitor shares Cloudflare's address, and each is still counted alone.
  const env3 = { KV: kv(), STATUS_KEY: 'k' };
  for (let i = 0; i < 25; i++) { const r = from(i, '198.51.100.' + i); r.headers.set('cf-connecting-ip', '2a06:98c0:3600::103'); assert.equal((await T.submit(r, env3, now)).status, 200); }
});

// ---------- Dec 22: a section the engine cannot check for real is LEFT OUT with an honest line ----------
const LO = {
  google: 'We could not look up your Google listing for this kind of business yet.',
  reviews: 'We could not look up your Google listing for this kind of business yet.',
  ai: 'We only run this check for heating and air, plumbing and electrical shops right now.',
  booking: 'We could not find your website from a real source yet.',
  category: 'We could not find your Google main category from a real source yet.',
};
const leftHtml = (line) => `<b>We left this part out.</b> ${line} We would rather leave it out than guess.`;
const bodyOf = (call) => { const raw = JSON.parse(call.init.body).raw.replace(/-/g, '+').replace(/_/g, '/'); const msg = Buffer.from(raw, 'base64').toString('utf8'); return Buffer.from(msg.split('\r\n\r\n')[1], 'base64').toString('utf8'); };
await test('Left out: one section the engine cannot check shows the honest line, is not pending, report is complete', () => {
  const r = T.renderReport({ ...base, sections: { ...FILLS, booking: { left_out: LO.booking } } });
  assert.equal(r.complete, true); assert.deepEqual(r.pending, []);
  assert.ok(r.html.includes(leftHtml(LO.booking)), 'honest line shown word for word');
  assert.equal((r.html.match(/We left this part out\./g) || []).length, 1, 'only that one section');
  assert.doesNotMatch(r.html, /Pending check/);
  assert.doesNotMatch(r.html, /out of 10/, 'no booking score is made up');
  assert.match(r.html, /4\.4 out of 5/, 'the other sections still show');
  assert.match(r.html, /Built from your real Google listing and a few quick checks\./, 'lead unchanged when Google was checked');
  assert.doesNotMatch(visible(r.html), DASH); assert.doesNotMatch(r.html, EMOJI);
});
await test('Left out: a blank or non-text left_out is ignored (section stays pending, never an empty honest line)', () => {
  for (const bad of ['', '   ', 5, null, true]) {
    const r = T.renderReport({ ...base, sections: { ...FILLS, booking: { left_out: bad } } });
    assert.equal(r.complete, false, JSON.stringify(bad)); assert.deepEqual(r.pending, ['4 Booking test']);
    assert.doesNotMatch(r.html, /We left this part out/);
  }
});
await test('All sections fill: no left-out text, lead, fixes and email are the same as before', () => {
  const rec = { ...base, sections: FILLS };
  const r = T.renderReport(rec);
  assert.equal(r.complete, true); assert.doesNotMatch(r.html, /left this part out|class="leftout"/);
  assert.match(r.html, /<p class="lead">Smyrna TN\. Built from your real Google listing and a few quick checks\. It is yours to keep\.<\/p>/);
  assert.match(T.ownerEmail({}, { ...rec, token: 'a'.repeat(48) }).text, /\nIt is built from your real Google listing and a few quick checks, and it ends with three fixes you can make yourself\.\n/);
  assert.equal(T.pickFixes(rec).length, 3);
});
await test('Google left out: no "set up your Google profile" fix, no "no Google profile" review line, lead and email do not claim a listing', () => {
  const rec = { ...base, sections: { ...FILLS, google: { left_out: LO.google }, reviews: { left_out: LO.reviews } } };
  const r = T.renderReport(rec);
  assert.equal(r.complete, true);
  assert.doesNotMatch(r.html, /Set up your free Google Business Profile|No Google profile yet|could not find a Google Business Profile/);
  assert.ok(r.html.includes(leftHtml(LO.google)));
  assert.doesNotMatch(r.html, /real Google listing/);
  assert.match(r.html, /<p class="lead">Smyrna TN\. Built from a few quick checks\. It is yours to keep\.<\/p>/);
  const m = T.ownerEmail({}, { ...rec, token: 'a'.repeat(48) });
  assert.doesNotMatch(m.text, /real Google listing/); assert.match(m.text, /It is built from a few quick checks, and it ends with three fixes/);
  // Google left out but reviews NOT given: the review section stays pending (no guessed "no profile" line)
  const r2 = T.renderReport({ ...base, sections: { ...FILLS, google: { left_out: LO.google }, reviews: undefined } });
  assert.deepEqual(r2.pending, ['2 Newest review']);
});
await test('Every section left out ("Something else"): no lookup call, complete, honest everywhere, and with LIVE on it is HELD for a person (never emailed), with one watch-list alert', async () => {
  const f = sendFetch();
  const shop = { ...REAL, trade: 'Something else', business_name: 'Test Couch Shop' };
  const env = { KV: kv(), STATUS_KEY: KEY, LOOKUP_URL: 'https://lookup.test/', LOOKUP_KEY: 'lk', ...GMAIL, LIVE: 'on', _f: f };
  const j = await (await T.submit(post(shop), env, at('2026-11-17T10:30:00-06:00'))).json();
  assert.equal(j.saved, true);
  await T.tick(env, at('2026-11-17T10:45:00-06:00'), f);
  const rec = () => JSON.parse(env.KV.m.get('req:' + j.id));
  assert.equal(f.calls.length, 0, 'no lookup call for a trade with no search (was a 400)'); assert.equal(rec().lookup_error || '', '');
  for (const [section, line] of Object.entries(LO)) await call(env, '/api/free-report/fill', { id: j.id, k: KEY, section, data: { left_out: line } });
  assert.equal(rec().complete, true); assert.deepEqual(rec().pending, []);
  const html = env.KV.m.get('rep:' + j.id);
  assert.equal((html.match(/We left this part out\./g) || []).length, 5);
  assert.doesNotMatch(html, /Pending check|real Google listing|Set up your free Google Business Profile|out of 10|out of 5/);
  assert.match(html, /We could not check these parts this time, so each one says that plainly\./);
  assert.doesNotMatch(html, /your kind of business yet/);
  assert.equal((html.match(/<ol class="plainlist"><li>/g) || []).length, 1, 'three general fixes still shown');
  assert.match(html, /Start your free 30 days/);
  const h = rec().hash;
  await mark(env, j.id, 1, 'checker-a', 'pass', h);
  const r = await (await mark(env, j.id, 2, 'checker-b', 'pass', h)).json();
  assert.equal(r.sent, false, 'an all-left-out report is never emailed by itself');
  assert.equal(r.blocked, 'every section was left out: held for a person, not emailed');
  assert.deepEqual(f.calls.map((c) => c.url), [], 'no token call, no send call');
  assert.equal(rec().status, 'checked'); assert.ok(env.KV.m.has('open:' + j.id), 'request stays open (goes overdue if nobody acts)');
  const alerts = () => [...env.KV.m.entries()].filter(([k, v]) => k.startsWith('watch:') && v.includes('Free report held for a person'));
  assert.equal(alerts().length, 1, 'one watch-list alert');
  await T.tick(env, at('2026-11-17T11:15:00-06:00'), f); await T.tick(env, at('2026-11-17T11:30:00-06:00'), f);
  assert.equal(f.calls.length, 0, 'still nothing sent on later runs'); assert.equal(alerts().length, 1, 'no repeat alert');
  // The email text itself (if a person sends it by hand) still never claims a Google listing.
  const body = T.ownerEmail({}, rec()).text;
  assert.doesNotMatch(body, /real Google listing/);
  assert.match(body, /We could not check the parts of this report this time, so it says that plainly instead of guessing/);
  assert.doesNotMatch(body, /your kind of business yet/);
  assert.doesNotMatch(body, DASH); assert.doesNotMatch(body, EMOJI); assert.doesNotMatch(body, /\bAI\b|guarantee|rank #|more jobs|more calls/i);
});
await test('No Google profile found (has_google_profile false) or Google not filled: lead and email never say "real Google listing"', () => {
  const noProf = { ...base, sections: { ...FILLS, google: { has_google_profile: false } } };
  const r = T.renderReport(noProf);
  assert.match(r.html, /could not find a Google Business Profile/);
  assert.doesNotMatch(r.html, /real Google listing/);
  assert.match(r.html, /<p class="lead">Smyrna TN\. Built from a few quick checks\. It is yours to keep\.<\/p>/);
  const m = T.ownerEmail({}, { ...noProf, token: 'a'.repeat(48) });
  assert.doesNotMatch(m.text, /real Google listing/); assert.match(m.text, /\nIt is built from a few quick checks, and it ends with three fixes you can make yourself\.\n/);
  for (const g of [undefined, {}, { has_google_profile: 'yes' }, { has_google_profile: 1 }]) {
    const rec = { ...base, sections: { ...FILLS, google: g } };
    assert.doesNotMatch(T.renderReport(rec).html, /real Google listing/, JSON.stringify(g));
    assert.doesNotMatch(T.ownerEmail({}, { ...rec, token: 'a'.repeat(48) }).text, /real Google listing/, JSON.stringify(g));
  }
  assert.match(T.renderReport({ ...base, sections: FILLS }).html, /Built from your real Google listing/, 'a found profile still says so');
});
await test('Left-out sections with LIVE off: two passes, status checked, nothing sent, no outside call', async () => {
  const f = sendFetch();
  const { env, id, rec } = await ready({ ...GMAIL, _f: f });
  await call(env, '/api/free-report/fill', { id, k: KEY, section: 'booking', data: { left_out: LO.booking } });
  await call(env, '/api/free-report/fill', { id, k: KEY, section: 'category', data: { left_out: LO.category } });
  assert.equal(rec().complete, true);
  const h = rec().hash;
  await mark(env, id, 1, 'checker-a', 'pass', h);
  const r = await (await mark(env, id, 2, 'checker-b', 'pass', h)).json();
  assert.equal(r.sent, false); assert.match(r.blocked, /LIVE is off/);
  await T.tick(env, at('2026-11-17T11:15:00-06:00'), f);
  assert.equal(f.calls.length, 0); assert.equal(rec().status, 'checked'); assert.ok(env.KV.m.has('open:' + id));
});
await test('Review list tells the engine this worker shows left-out sections; a real trade still calls the lookup', async () => {
  const { env } = await ready();
  const w = (await (await call(env, '/api/free-report/review?k=' + KEY)).json()).waiting[0];
  assert.equal(w.left_out_ok, true);
  const f = fakeFetch(FIX);
  const env2 = { KV: kv(), STATUS_KEY: KEY, LOOKUP_URL: 'https://lookup.test/', LOOKUP_KEY: 'lk' };
  await T.submit(post(REAL), env2, at('2026-11-17T10:30:00-06:00'));
  await T.tick(env2, at('2026-11-17T10:45:00-06:00'), f);
  assert.ok(f.calls.some((c) => c.url === 'https://lookup.test/'), 'heating and air still looks up');
});

// ---------- Dec 23 (0004): left-out wording and order ----------
const SELF_Q = 'You can run this one yourself in under a minute: ask ChatGPT "Who is the best heating and air company in Smyrna TN?" and see if your shop comes up.';
const NEAR = 'We could not finish this part in time for your report.';
const secOf = (html, title) => { const i = html.indexOf(title); assert.ok(i > 0, title); return html.slice(i, html.indexOf('</section>', i)); };
const headings = (html) => [...html.matchAll(/<h2><span class="num">\d+<\/span>([^<]+)<\/h2>/g)].map((m) => m[1]);
await test('0004: ChatGPT section left out never says "We ask both the question" or "rather leave it out than guess", and gives the exact question plainly', () => {
  for (const line of [SELF_Q, LO.ai]) {
    const r = T.renderReport({ ...base, sections: { ...FILLS, ai: { left_out: line } } });
    assert.equal(r.complete, true);
    const s3 = secOf(r.html, 'The ChatGPT and Gemini 2-minute test');
    assert.doesNotMatch(s3, /We ask both/); assert.doesNotMatch(s3, /rather leave it out than guess/);
    assert.match(s3, /We left this part out\./, 'checker 2 (freefill page_vs_data) still finds the left-out marker');
    assert.ok(visible(s3).includes(line.replace(/"/g, '&quot;').slice(0, 40)), 'engine line shown word for word');
    if (line === SELF_Q) assert.match(s3, /Here is the exact question to ask ChatGPT yourself\./);
    else assert.doesNotMatch(s3, /exact question/, 'no question promised when the engine did not give one');
    assert.doesNotMatch(visible(s3), DASH);
  }
  // A filled ChatGPT section is unchanged.
  const full = T.renderReport({ ...base, sections: FILLS }).html;
  assert.match(secOf(full, 'The ChatGPT and Gemini 2-minute test'), /We ask both the question your best customer would ask/);
  // Other left-out sections keep their wording.
  assert.ok(T.renderReport({ ...base, sections: { ...FILLS, booking: { left_out: LO.booking } } }).html.includes(leftHtml(LO.booking)));
});
await test('0004: a Google part we could not read never says "in time" (fill saves a plain line; page, saved data and review list agree)', async () => {
  const { env, id, rec } = await ready();
  for (const sec of ['google', 'reviews', 'category']) await call(env, '/api/free-report/fill', { id, k: KEY, section: sec, data: { left_out: NEAR, why: 'x', source: 'engine_left_out' } });
  await call(env, '/api/free-report/fill', { id, k: KEY, section: 'booking', data: { left_out: NEAR } });
  const r = rec(), html = env.KV.m.get('rep:' + id);
  assert.equal(r.complete, true);
  for (const sec of ['google', 'reviews', 'category']) {
    assert.equal(r.sections[sec].left_out, T.GOOGLE_LEFT_LINE[sec]); assert.equal(r.sections[sec].source, 'engine_left_out', 'other fields kept');
    assert.ok(html.includes(T.GOOGLE_LEFT_LINE[sec]));
  }
  for (const title of ['What we found on Google', 'Your newest review, and whether it got a reply', 'Your Google main category and the big job you want'])
    assert.doesNotMatch(secOf(html, title), /in time|later|soon/i, title);
  assert.equal(r.sections.booking.left_out, NEAR, 'non-Google parts unchanged');
  const w = (await (await call(env, '/api/free-report/review?k=' + KEY)).json()).waiting[0];
  assert.equal(w.sections.google.left_out, T.GOOGLE_LEFT_LINE.google, 'the engine reads the same line it will find on the page');
  assert.deepEqual(T.plainLeftOut('google', { left_out: LO.google }), { left_out: LO.google }, 'a line without "in time" is kept');
  assert.deepEqual(T.plainLeftOut('google', { has_google_profile: true }), { has_google_profile: true });
});
await test('0004: sections with real content come first, left-out sections after (trade order kept inside each group)', () => {
  const r = T.renderReport({ ...base, sections: { ...FILLS, google: { left_out: LO.google }, reviews: { left_out: LO.reviews }, ai: { left_out: SELF_Q } } });
  const h = headings(r.html);
  const iLast = Math.max(h.indexOf('Booking test from a phone'), h.indexOf('Your Google main category and the big job you want'));
  for (const t of ['What we found on Google', 'Your newest review, and whether it got a reply', 'The ChatGPT and Gemini 2-minute test']) assert.ok(h.indexOf(t) > iLast, t + ' after the real ones');
  assert.ok(h.indexOf('What we found on Google') < h.indexOf('Your newest review, and whether it got a reply'), 'trade order kept among left-out');
  // No left-out: same order as before (TOP_ORDER), for every trade kind.
  for (const trade of ['Heating and air', 'Plumbing', 'Electrical', 'Something else']) {
    const a = headings(T.renderReport({ ...base, trade, sections: FILLS }).html).slice(0, 5);
    const titles = { google: 'What we found on Google', reviews: 'Your newest review, and whether it got a reply', ai: 'The ChatGPT and Gemini 2-minute test', booking: 'Booking test from a phone', category: 'Your Google main category and the big job you want' };
    assert.deepEqual(a, T.TOP_ORDER[T.tradeKind({ ...base, trade })].map((k) => titles[k]), trade);
  }
  // Numbers still run 1, 2, 3 ... in page order.
  assert.deepEqual([...r.html.matchAll(/<span class="num">(\d+)<\/span>/g)].map((m) => +m[1]), headings(r.html).map((_, i) => i + 1));
});

await test('0005: booking section says the real number of fixes (One fix: / Two fixes: / Three fixes:), none when there are none', () => {
  const all = ['Put the phone number at the top.', 'Make the quote button bigger.', 'Say the towns you serve near the top.', 'A fourth one is never shown.'];
  for (const [n, head] of [[1, 'One fix:'], [2, 'Two fixes:'], [3, 'Three fixes:'], [4, 'Three fixes:']]) {
    const s4 = secOf(T.renderReport({ ...base, sections: { ...FILLS, booking: { score: 6, fixes: all.slice(0, n) } } }).html, 'Booking test from a phone');
    assert.ok(s4.includes(`<p>${head}</p>`), n + ' -> ' + head);
    assert.equal((s4.match(/<li>/g) || []).length, Math.min(n, 3), n + ' items');
    for (const w of ['One fix:', 'Two fixes:', 'Three fixes:'].filter((x) => x !== head)) assert.ok(!s4.includes(w), n + ' not ' + w);
  }
  const none = secOf(T.renderReport({ ...base, sections: { ...FILLS, booking: { score: 6, fixes: [] } } }).html, 'Booking test from a phone');
  assert.doesNotMatch(none, /fix(es)?:/); assert.match(none, /out of 10/);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
