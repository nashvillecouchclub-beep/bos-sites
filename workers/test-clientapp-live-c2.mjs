// C2 "every button" test against the LIVE site, FAKE clients only (worker deployed with LIVE=off: nothing is emailed,
// every action is saved and its internal email is marked would_send).
// Run: node workers/test-clientapp-live-c2.mjs [outDir]
//   outDir defaults to ../../c2-live (outside the repo). Writes <outDir>/c2-results.json and <outDir>/c2-shots/*.png.
// Only these three fake tokens are ever touched. Never add a real client's token here.
// Rate limit is 30 actions per link per hour: this run sends 22 on the trade link (21 kinds + 1 undo test), 4 on therapy, 1 on NCC.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(process.argv[2] || path.join(here, '..', '..', 'c2-live'));
const SHOTS = path.join(OUT, 'c2-shots');
fs.mkdirSync(SHOTS, { recursive: true });

const SITE = 'https://getbookedoutsolutions.com';
const C = {
  trade: 'e82dd6fabf589a3f6860e6bf70f97310ab02f293',
  therapy: 'f8998f57c4a4192fdfea9ae067d3fdcfcb0913be',
  ncc: '75d49cf1afdd7b92d330de217141884f9e09848b',
};
const UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, userAgent: UA };
const STAMP = new Date().toISOString().slice(0, 16);

const results = { trade: [], therapy: [], ncc: [] };
const findings = [];
const verify = [];
const consoleErrors = [];
const find = (s) => { if (!findings.includes(s)) findings.push(s); console.log('FINDING ' + s); };
const shot = (p, n) => p.screenshot({ path: path.join(SHOTS, n + '.png') }).catch(() => {});

// a small real PNG (24x24, gold square) for the photo upload
function png(w = 24, h = 24) {
  const crcT = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([0xed, 0xb5, 0x47], y * (w * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const PNG = path.join(OUT, 'c2-test-photo.png');
fs.writeFileSync(PNG, png());

// Safety: only run while the worker's LIVE switch is off, so no action email is really sent.
{ const pj = await (await fetch(SITE + '/api/app/ping', { headers: { 'user-agent': UA } })).json(); if (pj.live !== false) { console.error('LIVE is on (or ping failed): this test only runs with LIVE off. Stopping.'); process.exit(2); } }
const browser = await chromium.launch();
const ctx = await browser.newContext(PHONE);

async function open(who, hash = '') {
  const p = await ctx.newPage();
  p.on('pageerror', (e) => { consoleErrors.push(`${who} page error: ${e.message}`); });
  p.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`${who} console: ${m.text().slice(0, 200)}`); });
  p.on('response', (r) => { if (r.status() >= 400 && !/\/api\/app\/action/.test(r.url())) consoleErrors.push(`${who} HTTP ${r.status()} ${r.url().slice(0, 120)}`); });
  p.on('dialog', (d) => d.accept());
  const r = await p.goto(`${SITE}/app/${C[who]}/${hash ? '#' + hash : ''}`);
  if (!r || r.status() !== 200) throw new Error(`${who} page status ${r && r.status()}`);
  await p.waitForSelector('#app:not([hidden]) .top h1', { timeout: 20000 });
  return p;
}
async function go(p, route) {
  const cur = await p.evaluate(() => location.hash);
  if (cur === '#' + route) { await p.evaluate(() => { location.hash = '#home'; }); await p.waitForSelector('#screen[data-route="home"]'); }
  await p.evaluate((r) => { location.hash = '#' + r; }, route);
  await p.waitForSelector(`#screen[data-route="${route}"] .top h1`, { timeout: 10000 });
  await p.waitForTimeout(150);
}
// Run a UI action: fn does the taps; we capture the /api/app/action answer, then wait for "Done, we've got it."
async function ui(who, p, kind, fn, { note = '', waitDone = true, shotName = '' } = {}) {
  const rec = { kind, action_id: null, ok: false, error: null, via: 'ui' };
  if (note) rec.note = note;
  try {
    const resP = p.waitForResponse((r) => r.url().endsWith('/api/app/action') && r.request().method() === 'POST', { timeout: 15000 });
    await fn();
    const res = await resP;
    const j = await res.json().catch(() => ({}));
    const sent = JSON.parse(res.request().postData() || '{}');
    if (sent.kind !== kind) rec.error = `UI sent kind ${sent.kind}`;
    rec.action_id = j.id || null; rec.ok = !!(res.ok() && j.ok && sent.kind === kind); if (!j.ok) rec.error = `${res.status()} ${j.error || ''}`.trim();
    if (j.flag) rec.flag = true;
    if (j.staff_link) rec.staff_link_returned = true;
    rec.sent_data = sent.data && kind === 'photos' ? { ...sent.data, photos: `${(sent.data.photos || []).length} photo(s)` } : sent.data;
    if (rec.ok && waitDone) {
      await p.waitForSelector('button[data-undo]', { timeout: 5000 });
      if (shotName) await shot(p, shotName + '-undo-window');
      await p.waitForSelector("text=Done, we've got it.", { timeout: 15000 });
      rec.done_message = true;
      if (shotName) await shot(p, shotName + '-done');
      await p.waitForTimeout(1500); // the app reloads data.json after Done
    }
  } catch (e) { rec.error = rec.error || String(e.message || e).split('\n')[0]; }
  results[who].push(rec);
  console.log(`${rec.ok ? 'ok  ' : 'FAIL'} ${who} ${kind} ${rec.action_id || ''} ${rec.error || ''}`);
  return rec;
}
async function api(who, p, kind, data, note) {
  const r = await p.evaluate(async ({ token, kind, data }) => {
    const res = await fetch('/api/app/action', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, kind, data }) });
    return { status: res.status, j: await res.json().catch(() => ({})) };
  }, { token: C[who], kind, data });
  const rec = { kind, action_id: r.j.id || null, ok: !!r.j.ok, error: r.j.ok ? null : `${r.status} ${r.j.error || ''}`, via: 'api', note, sent_data: data };
  results[who].push(rec);
  console.log(`${rec.ok ? 'ok  ' : 'FAIL'} ${who} ${kind} ${rec.action_id || ''} (api) ${rec.error || ''}`);
  return rec;
}
const dataJson = async (who) => (await fetch(`${SITE}/app/${C[who]}/data.json`, { headers: { 'user-agent': UA } })).json();

// ======================================================================= TRADE
const D0 = await dataJson('trade');
fs.writeFileSync(path.join(OUT, 'trade-data-before.json'), JSON.stringify(D0, null, 2));
const newLeads = D0.leads.filter((l) => l.status === 'new');
const posts = D0.approvals.posts.filter((x) => !x.status || x.status === 'new');
const replies = D0.approvals.replies.filter((x) => !x.status || x.status === 'new');
const readySpecials = D0.approvals.specials.filter((x) => x.status === 'ready');
const openTodo = D0.todo.filter((t) => !t.done);
const addon = D0.addons.find((a) => !a.interested);
if (D0.staff) find('trade: an office manager link was already on before the test (staff_link_add would be refused).');
if (D0.billing_request && D0.billing_request.status !== 'done') find('trade: a pause/cancel request was already open before the test, so the billing form is hidden.');

const t = await open('trade');
await shot(t, 'trade-home');

// message
await go(t, 'messages/new');
const MSG = `C2 live test message ${STAMP}`;
await ui('trade', t, 'message', async () => { await t.fill('#m', MSG); await t.click('#screen form[data-kind=message] button[type=submit]'); }, { shotName: 'trade-message' });

// Undo test (one extra message, undone inside 10 s)
await go(t, 'messages/new');
const UNDO_MSG = `C2 undo test ${STAMP}`;
const undoRes = { kind: 'message (undo test)', action_id: null, ok: false, error: null, via: 'ui' };
try {
  const rP = t.waitForResponse((r) => r.url().endsWith('/api/app/action'));
  await t.fill('#m', UNDO_MSG); await t.click('#screen form[data-kind=message] button[type=submit]');
  const j = await (await rP).json(); undoRes.action_id = j.id;
  await t.waitForSelector('button[data-undo]');
  await shot(t, 'trade-undo-before');
  const uP = t.waitForResponse((r) => r.url().endsWith('/api/app/undo'));
  await t.click('button[data-undo]');
  const ur = await uP; const uj = await ur.json();
  undoRes.undo_response = { status: ur.status(), ...uj };
  await t.waitForSelector('text=Nothing was sent.', { timeout: 5000 });
  undoRes.screen = (await t.textContent('#screen .body')).replace(/\s+/g, ' ').trim();
  undoRes.ok = ur.ok() && uj.ok === true && uj.undone === true && /Undone/.test(undoRes.screen);
  await shot(t, 'trade-undo-after');
} catch (e) { undoRes.error = String(e.message || e).split('\n')[0]; }
results.trade.push(undoRes);
console.log(`${undoRes.ok ? 'ok  ' : 'FAIL'} trade undo ${undoRes.action_id} ${undoRes.error || ''}`);

// priority
await go(t, 'messages/priorities');
const PRI = `C2 live test priority ${STAMP}`;
await ui('trade', t, 'priority', async () => { await t.fill('#pr', PRI); await t.click('#screen form[data-kind=priority] button[type=submit]'); }, { shotName: 'trade-priority' });

// rating 2 stars
await go(t, 'messages/rate');
await ui('trade', t, 'rating', async () => { await t.click('[data-star="2"]'); await t.fill('#rt', `C2 live test rating, 2 stars ${STAMP}`); await t.click('#screen form[data-kind=rating] button[type=submit]'); }, { shotName: 'trade-rating' });
{ const r = results.trade.at(-1); if (r.ok && !r.flag) find('trade: 2-star rating came back without flag:true (low-rating flag not set).'); }

// approve_post (first waiting post), change_post (second)
if (posts.length >= 1) {
  await go(t, 'approve/posts');
  await ui('trade', t, 'approve_post', async () => { await t.click(`button[data-act="approve_post"][data-item="${posts[0].id}"]`); }, { shotName: 'trade-approve-post' });
} else find('trade: no post waiting, approve_post not possible in UI.');
if (posts.length >= 2) {
  await go(t, 'approve/posts');
  const id = posts[1].id;
  await ui('trade', t, 'change_post', async () => { await t.click(`button[data-show="ch-${id}"]`); await t.fill(`#t-${id}`, `C2 test: please change the first line ${STAMP}`); await t.click(`#ch-${id} button[type=submit]`); }, { shotName: 'trade-change-post' });
} else find('trade: only one waiting post, change_post not possible in UI.');

// approve_reply, then change_reply on the same (only) reply from a second tab opened before the approval
let t2 = null;
if (replies.length) {
  const rid = replies[0].id;
  t2 = await open('trade', 'approve/reviews');
  await go(t, 'approve/reviews');
  await ui('trade', t, 'approve_reply', async () => { await t.click(`button[data-act="approve_reply"][data-item="${rid}"]`); }, { shotName: 'trade-approve-reply' });
  if (replies.length >= 2) {
    const id2 = replies[1].id;
    await go(t, 'approve/reviews');
    await ui('trade', t, 'change_reply', async () => { await t.click(`button[data-show="ch-${id2}"]`); await t.fill(`#t-${id2}`, `C2 test change ${STAMP}`); await t.click(`#ch-${id2} button[type=submit]`); }, { shotName: 'trade-change-reply' });
  } else {
    find(`trade: only one review reply (${rid}) in the record; after Approve the screen shows "Approved" with no "Ask for a change" button, so change_reply was done from a second tab opened before the approval.`);
    await ui('trade', t2, 'change_reply', async () => { await t2.click(`button[data-show="ch-${rid}"]`); await t2.fill(`#t-${rid}`, `C2 test change ${STAMP}`); await t2.click(`#ch-${rid} button[type=submit]`); }, { note: 'second tab, opened before approve_reply', shotName: 'trade-change-reply' });
  }
  await t2.close(); t2 = null;
} else find('trade: no review reply waiting.');

// special: new request (what + when); approve a desk-proposed one if any
await go(t, 'approve/specials');
if (readySpecials.length) {
  await ui('trade', t, 'special', async () => { await t.click(`button[data-act="special"][data-item="${readySpecials[0].id}"]`); }, { note: 'approve desk-proposed special', shotName: 'trade-special-approve' });
  await go(t, 'approve/specials');
} else find('trade: no desk-proposed special (status ready) in the record, so special-approve was not tested.');
if (await t.$('#screen form[data-kind=special]:not([data-item])')) {
  await ui('trade', t, 'special', async () => {
    if (await t.$('#sw')) await t.selectOption('#sw', { index: 0 });
    await t.fill('#sn', 'C2 test: first 2 weeks of January');
    await t.click('#screen form[data-kind=special]:not([data-item]) button[type=submit]');
  }, { note: 'new special request', shotName: 'trade-special-new' });
} else find('trade: Run a special screen has no new-special form.');

// business_update
await go(t, 'more/business');
await ui('trade', t, 'business_update', async () => { await t.fill('#bf-holidays', `Closed Dec 25 and Jan 1 (C2 test ${STAMP})`); await t.click('#screen form[data-kind=business_update] button[type=submit]'); }, { shotName: 'trade-business' });

// photos (one generated PNG through "Choose from my photos")
await go(t, 'more/photos');
await ui('trade', t, 'photos', async () => {
  const fcP = t.waitForEvent('filechooser', { timeout: 5000 }).catch(() => null);
  await t.click('#pchoose');
  const fc = await fcP;
  if (fc) await fc.setFiles(PNG); else await t.setInputFiles('#pick', PNG);
  await t.waitForSelector('#pbtns button[type=submit]', { timeout: 8000 });
  await t.fill('#pn', 'C2 test photo');
  await t.click('#pbtns button[type=submit]');
}, { shotName: 'trade-photos' });

// vacation on, then off
await go(t, 'more/vacation');
await ui('trade', t, 'vacation', async () => { await t.click('button[data-act="vacation"][data-on="1"]'); }, { note: 'turn on', shotName: 'trade-vacation-on' });
await go(t, 'more/vacation');
try { await t.waitForSelector('button[data-act="vacation"][data-on="0"]', { timeout: 8000 }); } catch { find('trade: after turning vacation on, the Vacation screen did not offer "Turn off" within 8 s.'); }
await shot(t, 'trade-vacation-is-on');
await ui('trade', t, 'vacation', async () => { await t.click('button[data-act="vacation"][data-on="0"]'); }, { note: 'turn off', shotName: 'trade-vacation-off' });

// todo_done
if (openTodo.length) {
  await go(t, 'more/todo');
  await ui('trade', t, 'todo_done', async () => { await t.click(`button[data-act="todo_done"][data-item="${openTodo[0].id}"]`); }, { shotName: 'trade-todo' });
} else find('trade: no open to-do item.');

// addon_interest
if (addon) {
  await go(t, 'more/addons');
  await ui('trade', t, 'addon_interest', async () => { await t.click(`button[data-act="addon_interest"][data-item="${addon.id}"]`); }, { shotName: 'trade-addon' });
} else find('trade: no add-on to show interest in.');

// referral
await go(t, 'more/refer');
await ui('trade', t, 'referral', async () => { await t.fill('#rn', 'Test Referral'); await t.fill('#re', 'test-referral@example.com'); await t.click('#screen form[data-kind=referral] button[type=submit]'); }, { shotName: 'trade-referral' });

// staff_link_add, then staff_link_off
await go(t, 'more/staff');
await ui('trade', t, 'staff_link_add', async () => { await t.fill('#sn2', 'C2 Test Manager'); await t.fill('#se2', 'mgr-test@example.com'); await t.click('#screen form[data-kind=staff_link_add] button[type=submit]'); }, { shotName: 'trade-staff-add' });
{ const r = results.trade.at(-1); if (r.ok && !r.staff_link_returned) find('trade: staff_link_add answer had no staff_link.'); }
await go(t, 'more/staff');
try { await t.waitForSelector('button[data-act="staff_link_off"]', { timeout: 8000 }); } catch { find('trade: Office manager screen shows no "Turn off their link" after adding one.'); }
await shot(t, 'trade-staff-on');
await ui('trade', t, 'staff_link_off', async () => { await t.click('button[data-act="staff_link_off"]'); }, { shotName: 'trade-staff-off' });

// lead_won with an amount (first new lead); lead_lost on a second lead
if (newLeads.length) {
  await go(t, 'results/leads');
  const L = newLeads[0].id;
  await ui('trade', t, 'lead_won', async () => { await t.click(`button[data-show="won-${L}"]`); await t.fill(`#amt-${L}`, '525'); await t.click(`#won-${L} button[type=submit]`); }, { shotName: 'trade-lead-won' });
} else find('trade: no new lead, Mark won not on screen.');
if (newLeads.length >= 2) {
  await go(t, 'results/leads');
  const L2 = newLeads[1].id;
  await ui('trade', t, 'lead_lost', async () => { await t.click(`button[data-act="lead_lost"][data-item="${L2}"]`); }, { shotName: 'trade-lead-lost' });
} else {
  const rest = D0.leads.filter((l) => !newLeads[0] || l.id !== newLeads[0].id);
  const other = rest.find((l) => l.status === 'lost') || rest[0]; // prefer one already lost, so the fake record's money total is not changed
  find(`trade: the record has only ${newLeads.length} lead with status "new"; Mark won / Mark lost show only on new leads, so lead_lost on a second lead (${other && other.id}, status ${other && other.status}) has no UI button and was sent by API.`);
  if (other) await api('trade', t, 'lead_lost', { item: other.id, text: 'C2 test' }, `no UI button: lead ${other.id} is already ${other.status}`);
}

// pause_request, then cancel_request from a second tab opened before the pause
await go(t, 'more/billing');
const tb = await open('trade', 'more/billing');
await ui('trade', t, 'pause_request', async () => { await t.fill('#pcn', 'C2 test: slow season'); await t.click('#pc button[type=submit]'); }, { shotName: 'trade-pause' });
await go(t, 'more/billing');
const formGone = !(await t.$('#pc'));
await shot(t, 'trade-billing-after-pause');
if (formGone) find('trade: after a pause request, Billing hides the pause/cancel form ("We got your pause request"), so there is no way to send a cancel request until the desk answers; cancel_request was tapped from a second tab opened before the pause.');
if (await tb.$('#pc [data-cancel]')) {
  await ui('trade', tb, 'cancel_request', async () => { await tb.fill('#pcn', 'C2 test: cancel'); await tb.click('#pc [data-cancel]'); }, { note: 'second tab, opened before pause_request', shotName: 'trade-cancel' });
} else { find('trade: no "Ask to cancel" button on Billing.'); await api('trade', t, 'cancel_request', { text: 'C2 test' }, 'no UI button'); }
await tb.close();

// ======================================================================= THERAPY
const h = await open('therapy');
await shot(h, 'therapy-home');
await go(h, 'messages/new');
await ui('therapy', h, 'message', async () => { await h.fill('#m', `C2 live test message ${STAMP}`); await h.click('#screen form[data-kind=message] button[type=submit]'); }, { shotName: 'therapy-message' });
await go(h, 'messages/priorities');
const HPRI = `C2 live test priority ${STAMP}`;
await ui('therapy', h, 'priority', async () => { await h.fill('#pr', HPRI); await h.click('#screen form[data-kind=priority] button[type=submit]'); }, { shotName: 'therapy-priority' });
await go(h, 'messages/rate');
await ui('therapy', h, 'rating', async () => { await h.click('[data-star="2"]'); await h.fill('#rt', `C2 test 2 stars ${STAMP}`); await h.click('#screen form[data-kind=rating] button[type=submit]'); }, { shotName: 'therapy-rating' });
{ const r = results.therapy.at(-1); if (r.ok && !r.flag) find('therapy: 2-star rating came back without flag:true.'); }
await go(h, 'more/photos');
{
  const title = await h.textContent('#screen .top h1');
  const body = await h.textContent('#screen .body');
  const btn = (await h.textContent('#ptake')).trim();
  const chk = { title, take_button: btn, banner: /Office and practice photos only, never anything about your own clients\./.test(body) };
  verify.push({ client: 'therapy', check: 'photo screen wording', ...chk, ok: /office/i.test(btn) && /practice/i.test(title) && chk.banner });
  if (!/office/i.test(btn)) find(`therapy: photo button says "${btn}", not office photos.`);
  if (!/practice/i.test(btn)) find(`therapy: the take-photo button says "${btn}" (office only; "practice" is in the screen title "${title}" and the banner, not on the button).`);
  await shot(h, 'therapy-photos');
}
await ui('therapy', h, 'photos', async () => {
  const fcP = h.waitForEvent('filechooser', { timeout: 5000 }).catch(() => null);
  await h.click('#pchoose');
  const fc = await fcP;
  if (fc) await fc.setFiles(PNG); else await h.setInputFiles('#pick', PNG);
  await h.waitForSelector('#pbtns button[type=submit]', { timeout: 8000 });
  await h.click('#pbtns button[type=submit]');
}, { shotName: 'therapy-photos-send' });
// no lead buttons, no lead names anywhere
{
  const routes = ['home', 'results', 'results/leads', 'results/inquiries', 'messages', 'more', 'approve'];
  let leadBtns = 0, telLinks = 0; const texts = [];
  for (const r of routes) {
    await go(h, r).catch(() => {});
    leadBtns += await h.$$eval('[data-act="lead_lost"], [data-act="lead_won"], form[data-kind="lead_won"], [data-show^="won-"]', (x) => x.length);
    telLinks += await h.$$eval('a[href^="tel:"], a[href^="sms:"]', (x) => x.length);
    texts.push(await h.evaluate(() => document.body.innerText));
  }
  await go(h, 'results/leads'); await shot(h, 'therapy-inquiries');
  const HD = await dataJson('therapy');
  const all = texts.join('\n') + JSON.stringify(HD) + (await h.evaluate((tok) => JSON.stringify(Object.entries(localStorage).filter(([k]) => k.includes(tok))), C.therapy));
  const leakedNames = /Sample Lead|Fake Inquirer|Mark won|Mark lost|"name":"(?!Test Counseling)/.test(all);
  verify.push({ client: 'therapy', check: 'no lead_won/lead_lost buttons, no tel/sms, no lead names', lead_buttons: leadBtns, tel_sms_links: telLinks, data_leads: HD.leads, names_found: leakedNames, ok: leadBtns === 0 && telLinks === 0 && !leakedNames && Array.isArray(HD.leads) && HD.leads.length === 0 });
  if (leadBtns) find(`therapy: ${leadBtns} lead won/lost buttons found.`);
  if (leakedNames) find('therapy: a lead name or Mark won/lost text found on screen or in data.json.');
}

// ======================================================================= NCC
const n = await open('ncc');
await shot(n, 'ncc-home');
const ND = await dataJson('ncc');
await go(n, 'messages/new');
const NMSG = `C2 live test message ${STAMP}`;
await ui('ncc', n, 'message', async () => { await n.fill('#m', NMSG); await n.click('#screen form[data-kind=message] button[type=submit]'); }, { shotName: 'ncc-message' });
const npost = (ND.approvals.posts || []).find((x) => !x.status || x.status === 'new');
if (npost) { await go(n, 'approve/posts'); await ui('ncc', n, 'approve_post', async () => { await n.click(`button[data-act="approve_post"][data-item="${npost.id}"]`); }, { shotName: 'ncc-approve-post' }); }
else verify.push({ client: 'ncc', check: 'approve_post', ok: true, note: 'no posts in the NCC record, so approve_post skipped (as asked)' });

// ======================================================================= wait 20 s, reload, check every action shows
console.log('waiting 20 s, then reloading');
await new Promise((r) => setTimeout(r, 20000));
const id = (who, kind, i = 0) => (results[who].filter((r) => r.kind === kind && r.ok)[i] || {}).action_id;
const check = (client, what, cond, extra = {}) => { verify.push({ client, check: what, ok: !!cond, ...extra }); if (!cond) find(`${client}: after reload, ${what} NOT shown.`); console.log(`${cond ? 'ok  ' : 'FAIL'} verify ${client}: ${what}`); };

{
  const D = await dataJson('trade');
  fs.writeFileSync(path.join(OUT, 'trade-data-after.json'), JSON.stringify(D, null, 2));
  const mail = D.correspondence.find((m) => m.id === id('trade', 'message'));
  check('trade', 'message in Emails (From you)', mail && mail.text === MSG && mail.dir === 'in', { id: id('trade', 'message') });
  check('trade', 'undone message is NOT in Emails', !D.correspondence.some((m) => m.text === UNDO_MSG), { id: undoRes.action_id });
  const pr = D.priorities.find((x) => x.id === id('trade', 'priority'));
  check('trade', 'priority in Priorities with status received', pr && pr.status === 'received' && pr.text === PRI);
  if (posts[0]) check('trade', `post ${posts[0].id} approved`, (D.approvals.posts.find((x) => x.id === posts[0].id) || {}).status === 'approved');
  if (posts[1]) check('trade', `post ${posts[1].id} change asked`, (D.approvals.posts.find((x) => x.id === posts[1].id) || {}).status === 'change');
  if (replies[0]) { const r = D.approvals.replies.find((x) => x.id === replies[0].id) || {}; check('trade', `reply ${replies[0].id} shows the last action (change asked, after approve)`, r.status === 'change', { status: r.status, change: r.change }); }
  const sp = D.approvals.specials.find((x) => x.id === id('trade', 'special'));
  check('trade', 'special request listed as requested', sp && sp.status === 'requested' && /January/.test(sp.when), { special: sp });
  check('trade', 'business update status sent with pending holidays', D.business && D.business.status === 'sent' && /C2 test/.test((D.business.pending || {}).holidays || ''));
  check('trade', 'vacation back off', D.vacation === false);
  if (openTodo[0]) check('trade', `to-do ${openTodo[0].id} done`, (D.todo.find((x) => x.id === openTodo[0].id) || {}).done === true);
  if (addon) check('trade', `add-on ${addon.id} interested`, (D.addons.find((x) => x.id === addon.id) || {}).interested === true);
  check('trade', 'office manager link off again (staff null)', D.staff === null);
  if (newLeads[0]) { const l = D.leads.find((x) => x.id === newLeads[0].id) || {}; check('trade', `lead ${newLeads[0].id} won $525`, l.status === 'won' && l.amount === 525, { lead: { id: l.id, status: l.status, amount: l.amount } }); }
  const lostRec = results.trade.find((r) => r.kind === 'lead_lost');
  if (lostRec && lostRec.sent_data) check('trade', `lead ${lostRec.sent_data.item} lost`, (D.leads.find((x) => x.id === lostRec.sent_data.item) || {}).status === 'lost');
  check('trade', 'billing request recorded (last = cancel_request, received)', D.billing_request && D.billing_request.kind === 'cancel_request' && D.billing_request.status === 'received', { billing_request: D.billing_request });
  verify.push({ client: 'trade', check: 'rating / photos / referral / staff_link_add are not part of data.json (desk-only), cannot be confirmed from the client view', ok: null });

  // what the client actually sees after a reload
  const p = await open('trade');
  for (const [r, want] of [['messages/mail', MSG], ['messages/priorities', PRI], ['approve/posts', 'Approved'], ['approve/reviews', "Change asked for"], ['approve/specials', 'being built'],
    ['more/business', 'We got your changes'], ['more/vacation', 'Vacation mode is off'], ['more/todo', '2 of 3 done'], ['more/addons', "We'll be in touch"], ['more/staff', 'Add my office manager'],
    ['results/leads', 'Won $525'], ['more/billing', 'We got your cancel request']]) {
    await go(p, r);
    const txt = await p.textContent('#screen');
    check('trade', `screen #${r} shows "${want}"`, txt.includes(want));
    await shot(p, 'verify-trade-' + r.replace(/\//g, '_'));
  }
  const pr2 = await (await go(p, 'messages/priorities'), p.$$eval('#screen .card', (cs) => cs.map((c) => c.innerText)));
  check('trade', 'Priorities card shows status Received', pr2.some((x) => x.includes(PRI) && /Received/.test(x)));
  await p.close();
}
{
  const D = await dataJson('therapy');
  check('therapy', 'message in Emails', D.correspondence.some((m) => m.id === id('therapy', 'message')));
  const pr = D.priorities.find((x) => x.id === id('therapy', 'priority'));
  check('therapy', 'priority received', pr && pr.status === 'received');
  const p = await open('therapy', 'messages/priorities');
  check('therapy', 'Priorities screen shows it Received', (await p.textContent('#screen')).includes(HPRI) && /Received/.test(await p.textContent('#screen')));
  await shot(p, 'verify-therapy-priorities');
  await go(p, 'messages/mail'); await shot(p, 'verify-therapy-mail');
  await p.close();
}
{
  const D = await dataJson('ncc');
  check('ncc', 'message in Emails', D.correspondence.some((m) => m.id === id('ncc', 'message') && m.text === NMSG));
  const p = await open('ncc', 'messages/mail');
  check('ncc', 'Emails screen shows the message', (await p.textContent('#screen')).includes(NMSG));
  await shot(p, 'verify-ncc-mail');
  await p.close();
}

for (const w of Object.keys(results)) for (const r of results[w]) { if (!r.ok) find(`${w}: ${r.kind} failed (${r.error}).`); if (r.ok && r.via === 'ui' && r.done_message === undefined && r.kind !== 'message (undo test)') find(`${w}: ${r.kind} never showed "Done, we've got it."`); }
for (const e of [...new Set(consoleErrors)]) find('console/network: ' + e);

const outFile = path.join(OUT, 'c2-results.json');
fs.writeFileSync(outFile, JSON.stringify({ run_at: new Date().toISOString(), site: SITE, live: (await (await fetch(SITE + '/api/app/ping', { headers: { 'user-agent': UA } })).json()).live,
  ...results, findings, verify, console_errors: [...new Set(consoleErrors)] }, null, 2));
await browser.close();
console.log(`\nresults: ${outFile}\nshots:   ${SHOTS}`);
