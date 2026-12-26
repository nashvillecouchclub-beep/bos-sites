// B5 Dec 23: a starter record from tools/make_app_records.py opens as the client's private app page.
// Run: node workers/test-clientapp-starter.mjs   No network: fetch is mocked; KV / Durable Objects in memory. FAKE client only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import W from './bookedout-clientapp.js';
import { makeEnv } from './clientapp-devserver.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const test = async (n, fn) => { try { await fn(); pass++; console.log('ok   ' + n); } catch (e) { fail++; console.log('FAIL ' + n + '\n     ' + (e && e.stack || e)); } };
globalThis.fetch = async () => { throw new Error('no network in tests'); };
const S = 'https://getbookedoutsolutions.com';
const ctx = { waitUntil() {} };
const env = makeEnv({ STATUS_KEY: 'desk-key' });
const get = (p) => W.fetch(new Request(S + p), env, ctx);
const deskPost = (p, b) => W.fetch(new Request(S + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-desk-key': 'desk-key' }, body: JSON.stringify(b) }), env, ctx);

const d = mkdtempSync(join(tmpdir(), 'b5-starter-'));
writeFileSync(join(d, 'app.json'), JSON.stringify({ clients: [
  { id: 'fake-b5-plumbing', kind: 'trade', business_name: '(FAKE) B5 Plumbing' },
  { id: 'fake-b5-therapy', kind: 'therapy', business_name: '(FAKE) B5 Counseling' }] }));
execFileSync('python3', [join(HERE, '..', 'tools', 'make_app_records.py'), '--data', join(d, 'app.json'), '--out', join(d, 'out')]);
const starter = (id) => JSON.parse(readFileSync(join(d, 'out', id + '.record.json'), 'utf8'));

for (const id of ['fake-b5-plumbing', 'fake-b5-therapy']) {
  await test(`${id}: desk save gives a private link that opens, noindex, business name only`, async () => {
    const r = await deskPost('/api/app/desk/record', { record: { ...starter(id), email: 'owner@' + id + '.example.com' } });
    const j = await r.json();
    assert.equal(r.status, 200, JSON.stringify(j));
    assert.match(j.link, /^https:\/\/getbookedoutsolutions\.com\/app\/[a-f0-9]{32,64}\/$/);
    const tok = j.link.match(/\/app\/([a-f0-9]+)\//)[1];
    const page = await get(`/app/${tok}/`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /<meta name="robots" content="noindex,nofollow">/);
    const data = await (await get(`/app/${tok}/data.json`)).json();
    assert.equal(data.name, starter(id).business_name);
    assert.equal(JSON.stringify(data).includes('owner@'), false, 'the email never shows in the page data');
    assert.ok(data.help.some((h) => h.url === S + '/help/app_install/'));
    const again = await (await deskPost('/api/app/desk/record', { record: { ...starter(id), email: 'owner@' + id + '.example.com' } })).json();
    assert.equal(again.link, j.link, 'saving the starter again keeps the same link (the registry entry stays right)');
  });
}
await test('a made-up token shows nothing of the client', async () => {
  const r = await get('/app/' + 'b'.repeat(40) + '/data.json');
  assert.notEqual(r.status, 200);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
