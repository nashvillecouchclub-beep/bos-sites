// B13 Dec 13: answers worker tests for the day-30 price card (answer id price30). Run: node workers/test-answers-price30.mjs
import assert from 'node:assert/strict';
const W = (await import('./bookedout-answers.js')).default;
const T = 'd'.repeat(40), T2 = 'e'.repeat(40);
function kv(init) { const m = new Map(Object.entries(init)); return { get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => m.set(k, v), list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })) }), m }; }
const REG = { client: 'preview-only', client_name: 'PREVIEW', items: {
  price30: { title: 'Is this priced right?', choices: ['Too high', 'Fair', 'Too low'], kind: 'price', max_note: 300 },
  post1: { title: 'A post' } } };
// T2: an older-style register that lists price30 without kind (strict rules still apply by id)
const REG2 = { client: 'preview-only', items: { price30: { title: 'Is this priced right?', choices: ['Too high', 'Fair', 'Too low', 'approved'] } } };
const env = { KV: kv({ ['page:' + T]: JSON.stringify(REG), ['page:' + T2]: JSON.stringify(REG2) }) };
const ctx = { waitUntil() {} };
const post = async (b) => { const r = await W.fetch(new Request('https://x/api/client-answer', { method: 'POST', body: JSON.stringify(b) }), env, ctx); return { status: r.status, j: await r.json() }; };
const get = async (p) => (await W.fetch(new Request('https://x' + p), env, ctx)).json();
let n = 0; const t = async (name, fn) => { await fn(); n++; console.log('ok   ' + name); };

await t('each valid answer saves', async () => {
  for (const a of ['Too high', 'Too low', 'Fair']) { const r = await post({ token: T, answers: [{ item: 'price30', answer: a }] }); assert.equal(r.status, 200); assert.equal(r.j.saved, true); }
});
await t('agg + ans + log hold the latest answer', async () => {
  const agg = JSON.parse(env.KV.m.get('agg:' + T)); assert.equal(agg.price30.answer, 'Fair');
  assert.equal(JSON.parse(env.KV.m.get(`ans:${T}:price30`)).answer, 'Fair');
  assert.ok([...env.KV.m.keys()].some((k) => k.startsWith('log:') && k.endsWith(`:${T}:price30`)));
});
await t('optional note saved, 300 chars ok', async () => {
  const r = await post({ token: T, answers: [{ item: 'price30', answer: 'Too high', note: 'x'.repeat(300) }] }); assert.equal(r.j.saved, true);
  assert.equal(JSON.parse(env.KV.m.get('agg:' + T)).price30.note.length, 300);
});
await t('state read path shows price30', async () => {
  const s = await get(`/api/client-answer/state?t=${T}`); assert.equal(s.answers.price30.answer, 'Too high');
});
await t('note over 300 chars rejected, nothing changes', async () => {
  const before = env.KV.m.get('agg:' + T);
  const r = await post({ token: T, answers: [{ item: 'price30', answer: 'Fair', note: 'y'.repeat(301) }] });
  assert.equal(r.status, 400); assert.equal(r.j.error, 'note too long'); assert.equal(env.KV.m.get('agg:' + T), before);
});
await t('base answers (approved/change/done/help) rejected for price30', async () => {
  for (const a of ['approved', 'change', 'done', 'help']) { const r = await post({ token: T, answers: [{ item: 'price30', answer: a, note: 'n' }] }); assert.equal(r.status, 400, a); assert.equal(r.j.error, 'bad answer'); }
});
await t('wrong case, padded, empty, unknown and non-string answers rejected', async () => {
  for (const a of ['fair', 'FAIR', ' Fair', 'Fair ', '', 'Way too high', 'Too high!', null, 3, ['Fair'], { a: 'Fair' }]) {
    const r = await post({ token: T, answers: [{ item: 'price30', answer: a }] }); assert.equal(r.status, 400, JSON.stringify(a));
  }
});
await t('non-string note rejected', async () => {
  for (const note of [5, { x: 1 }, ['a']]) { const r = await post({ token: T, answers: [{ item: 'price30', answer: 'Fair', note }] }); assert.equal(r.status, 400); assert.equal(r.j.error, 'bad note'); }
});
await t('bad price30 in a batch saves nothing', async () => {
  const before = env.KV.m.get('agg:' + T);
  const r = await post({ token: T, answers: [{ item: 'post1', answer: 'approved' }, { item: 'price30', answer: 'cheap' }] });
  assert.equal(r.status, 400); assert.equal(env.KV.m.get('agg:' + T), before);
});
await t('strict by id even if a register lists extra choices', async () => {
  assert.equal((await post({ token: T2, answers: [{ item: 'price30', answer: 'approved' }] })).status, 400);
  assert.equal((await post({ token: T2, answers: [{ item: 'price30', answer: 'Too low' }] })).j.saved, true);
});
await t('other cards unchanged: approve ok, change still needs a note', async () => {
  assert.equal((await post({ token: T, answers: [{ item: 'post1', answer: 'approved' }] })).j.saved, true);
  assert.equal((await post({ token: T, answers: [{ item: 'post1', answer: 'change' }] })).status, 400);
});
await t('page finishes when price30 + post1 answered', async () => {
  assert.ok(env.KV.m.get('fin:' + T));
});
await t('price30 not on the page register is refused', async () => {
  const T3 = 'f'.repeat(40); env.KV.m.set('page:' + T3, JSON.stringify({ client: 'x', items: { a: { title: 'A' } } }));
  assert.equal((await post({ token: T3, answers: [{ item: 'price30', answer: 'Fair' }] })).status, 400);
});
console.log(`all ${n} price30 worker tests passed`);
