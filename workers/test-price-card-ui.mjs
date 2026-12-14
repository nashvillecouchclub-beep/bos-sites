// B13 Dec 13: headless render test of the day-30 price card preview page (tools/fixtures/price30-preview.html).
// Run: node workers/test-price-card-ui.mjs   (installed Playwright + Chromium; no network: the page and API are faked
// in-process, and the API calls go to the REAL answers worker code with an in-memory KV).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const HTML = fs.readFileSync(path.join(here, '..', 'tools', 'fixtures', 'price30-preview.html'), 'utf8');
const REG = fs.readFileSync(path.join(here, '..', 'tools', 'fixtures', 'price30-preview.register.json'), 'utf8');
const W = (await import('./bookedout-answers.js')).default;
const TOK = '7e57' + '0'.repeat(35) + '1';
const m = new Map([['page:' + TOK, REG]]);
const env = { KV: { get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => m.set(k, v), list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })) }) } };
const posts = [];
const browser = await chromium.launch();
let pass = 0, fail = 0;
const ok = (c, msg) => { if (!c) throw new Error(msg); };
const t = async (n, fn) => { try { await fn(); pass++; console.log('ok   ' + n); } catch (e) { fail++; console.log('FAIL ' + n + '\n     ' + String(e.message || e).split('\n')[0]); } };
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.route('**/*', async (route) => {
    const req = route.request(), u = new URL(req.url());
    if (u.pathname === `/c/${TOK}/`) return route.fulfill({ status: 200, contentType: 'text/html', body: HTML });
    if (u.pathname.startsWith('/api/client-answer')) {
      if (req.method() === 'POST') posts.push(JSON.parse(req.postData()));
      const r = await W.fetch(new Request(req.url(), { method: req.method(), body: req.method() === 'POST' ? req.postData() : undefined }), env, { waitUntil() {} });
      return route.fulfill({ status: r.status, contentType: 'application/json', body: await r.text() });
    }
    return route.fulfill({ status: 204, body: '' }); // fonts etc.
  });
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
  await page.goto(`https://preview.test/c/${TOK}/`);
  await t('card renders with title, 3 buttons, note box, no Change/Approve button', async () => {
    const card = page.locator('#c-price30');
    ok((await card.locator('h3').textContent()) === 'Is this priced right?', 'title');
    const labels = await card.locator('.btn.pick').allTextContents();
    ok(JSON.stringify(labels) === JSON.stringify(['Too high', 'Fair', 'Too low']), 'buttons ' + labels);
    ok((await card.locator('[data-act="chg"],[data-act="yes"]').count()) === 0, 'no change/approve');
    ok((await card.locator('#pn-price30').getAttribute('maxlength')) === '300', 'maxlength');
    ok(/If you were paying/.test(await card.textContent()), 'free wording');
    ok((await card.locator('[data-act="ask"]').count()) === 1, 'ask a question kept');
  });
  await t('no horizontal scroll at phone width', async () => {
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'overflow');
  });
  await t('tap Fair with a note saves answer + note through the worker', async () => {
    await page.fill('#pn-price30', 'Fair for what we got this month.');
    await page.click('#c-price30 [data-v="Fair"]');
    await page.waitForFunction(() => /Your answer: Fair/.test(document.getElementById('st-price30').textContent), null, { timeout: 5000 });
    const last = posts.at(-1);
    ok(last.answers[0].item === 'price30' && last.answers[0].answer === 'Fair' && last.answers[0].note === 'Fair for what we got this month.', JSON.stringify(last));
    const agg = JSON.parse(m.get('agg:' + TOK)); ok(agg.price30.answer === 'Fair', 'agg');
    ok(/Fair for what we got/.test(await page.locator('#st-price30').textContent()), 'note shown');
    ok((await page.locator('#c-price30 .btn.pick.on').textContent()) === 'Fair', 'selected');
  });
  await t('tap with empty note also saves (note optional)', async () => {
    await page.fill('#pn-price30', '');
    await page.click('#c-price30 [data-v="Too low"]');
    await page.waitForFunction(() => /Your answer: Too low/.test(document.getElementById('st-price30').textContent), null, { timeout: 5000 });
    ok(JSON.parse(m.get('agg:' + TOK)).price30.answer === 'Too low', 'agg');
  });
  await t('answer is back after reload (state read path)', async () => {
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.waitForFunction(() => /Too low/.test(document.getElementById('st-price30').textContent), null, { timeout: 5000 });
  });
  await t('no page errors', async () => ok(!errs.length, errs.join(' | ')));
} finally { await browser.close(); }
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
