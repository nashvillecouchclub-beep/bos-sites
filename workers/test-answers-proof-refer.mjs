// B11/B12 Dec 13: the answers worker saves proof17 (Sarah + Stones River) and refer1 (Sarah only) like any other card.
// Uses the real worker code, an in-memory KV and the repo page registers. Fake tokens only. Run: node workers/test-answers-proof-refer.mjs
import W from './bookedout-answers.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const test = async (n, fn) => { try { await fn(); pass++; console.log('ok   ' + n); } catch (e) { fail++; console.log('FAIL ' + n + '\n     ' + e.message); } };
const store = new Map();
const KV = {
  get: async (k) => (store.has(k) ? store.get(k) : null),
  put: async (k, v) => { store.set(k, v); },
  list: async ({ prefix }) => ({ keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })) }),
};
const env = { KV };
const ctx = { waitUntil: () => {} };
const SARAH = 'a'.repeat(32), JAMIE = 'b'.repeat(32);
const reg = (f) => readFileSync(new URL('../clients/pages/' + f + '.register.json', import.meta.url), 'utf8');
store.set('page:' + SARAH, reg('sarah-barre-harrison-2026-12-01'));
store.set('page:' + JAMIE, reg('stones-river-2026-12-14'));
const post = async (token, answers) => {
  const r = await W.fetch(new Request('https://x/api/client-answer', { method: 'POST', body: JSON.stringify({ token, answers }) }), env, ctx);
  return { status: r.status, body: await r.json() };
};
const state = async (token) => (await (await W.fetch(new Request('https://x/api/client-answer/state?t=' + token), env, ctx)).json()).answers;

for (const a of ['Yes, use my business name', 'Yes, but no name', 'No thanks']) {
  await test(`Sarah proof17 "${a}" saves`, async () => {
    const r = await post(SARAH, [{ item: 'proof17', answer: a, note: '' }]);
    assert.equal(r.status, 200); assert.equal(r.body.saved, true);
    assert.equal(JSON.parse(store.get(`ans:${SARAH}:proof17`)).answer, a);
    assert.equal((await state(SARAH)).proof17.answer, a);
  });
}
for (const a of ['Yes, recommend me', 'No thanks']) {
  await test(`Sarah refer1 "${a}" saves`, async () => {
    const r = await post(SARAH, [{ item: 'refer1', answer: a }]);
    assert.equal(r.body.saved, true); assert.equal((await state(SARAH)).refer1.answer, a);
  });
}
for (const a of ['Yes, use my practice name', 'Yes, but no name', 'No thanks']) {
  await test(`Stones River proof17 "${a}" saves`, async () => {
    const r = await post(JAMIE, [{ item: 'proof17', answer: a }]);
    assert.equal(r.body.saved, true); assert.equal((await state(JAMIE)).proof17.answer, a);
  });
}
await test('Stones River has no refer1: the worker refuses it and saves nothing', async () => {
  const before = store.size;
  const r = await post(JAMIE, [{ item: 'refer1', answer: 'Yes, recommend me' }]);
  assert.equal(r.status, 400); assert.equal(r.body.saved, false); assert.match(r.body.error, /unknown item/);
  assert.equal(store.size, before); assert.equal(store.has(`ans:${JAMIE}:refer1`), false);
});
await test('an answer that is not on the card is refused (no made-up consent)', async () => {
  for (const [t, item, a] of [[SARAH, 'proof17', 'Yes'], [SARAH, 'refer1', 'Yes, but no name'], [JAMIE, 'proof17', 'Yes, use my business name']]) {
    const r = await post(t, [{ item, answer: a }]);
    assert.equal(r.status, 400, `${item} ${a}`); assert.equal(r.body.error, 'bad answer');
  }
});
await test('Stones River "Change this" with a note saves; without a note is refused', async () => {
  assert.equal((await post(JAMIE, [{ item: 'proof17', answer: 'change', note: 'Only first name please' }])).body.saved, true);
  assert.equal((await post(JAMIE, [{ item: 'proof17', answer: 'change', note: ' ' }])).body.error, 'empty change note');
});
await test('a later tap replaces the earlier one (she can change her mind)', async () => {
  await post(SARAH, [{ item: 'proof17', answer: 'Yes, use my business name' }]);
  await new Promise((r) => setTimeout(r, 5));
  await post(SARAH, [{ item: 'proof17', answer: 'No thanks' }]);
  assert.equal((await state(SARAH)).proof17.answer, 'No thanks');
  assert.equal(JSON.parse(store.get('agg:' + SARAH)).proof17.answer, 'No thanks');
});
await test('register totals count the new cards', async () => {
  const r = await post(SARAH, [{ item: 'refer1', answer: 'No thanks' }]);
  assert.equal(r.body.total, Object.keys(JSON.parse(reg('sarah-barre-harrison-2026-12-01')).items).length);
  assert.equal(r.body.total, 22);
});

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
