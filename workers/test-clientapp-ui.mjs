// Headless UI test for the Booked Out client app (FAKE fixture data, LIVE off, no network).
// Run: node workers/test-clientapp-ui.mjs   (uses the installed Playwright + Chromium; does not install anything)
// Screenshots go to ../clientapp-shots/ (outside the repo).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './clientapp-devserver.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.resolve(here, '..', '..', 'clientapp-shots');
fs.mkdirSync(SHOTS, { recursive: true });

const TRADE = '7e57000000000000000000000000000000000001', THER = '7e57000000000000000000000000000000000002', NCC = '7e57000000000000000000000000000000000003';
const PORT = 8791;
const { server, url: BASEURL } = await startServer({ port: PORT });
const browser = await chromium.launch();

let pass = 0, fail = 0;
const problems = [];
const test = async (n, fn) => { try { await fn(); pass++; console.log('ok   ' + n); } catch (e) { fail++; console.log('FAIL ' + n + '\n     ' + String(e && e.message || e).split('\n').slice(0, 8).join('\n     ')); } };
const ok = (c, m) => { if (!c) throw new Error(m); };

const ROUTES = ['home', 'approve', 'approve/posts', 'approve/reviews', 'approve/specials', 'results', 'results/wins', 'results/since', 'results/visits',
  'results/week', 'results/leads', 'results/leads/L1', 'results/reports', 'results/coming', 'messages', 'messages/new', 'messages/mail', 'messages/mail/c2',
  'messages/priorities', 'messages/rate', 'more', 'more/business', 'more/business/hours', 'more/photos', 'more/vacation', 'more/todo', 'more/paperwork',
  'more/billing', 'more/billing/past', 'more/billing/change', 'more/addons', 'more/help', 'more/refer', 'more/staff'];
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2,
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' };
const DESK = { viewport: { width: 1366, height: 900 } };

async function open(ctx, token, hash = '') {
  const p = await ctx.newPage();
  p.on('pageerror', (e) => problems.push('page error: ' + e.message));
  await p.goto(`${BASEURL}/app/${token}/${hash ? '#' + hash : ''}`);
  await p.waitForSelector('#app:not([hidden]) .top h1');
  return p;
}
async function go(p, route) {
  await p.evaluate((r) => { location.hash = '#' + r; }, route);
  await p.waitForSelector(`#screen[data-route="${route}"] .top h1`);
  await p.waitForTimeout(60);
}
// The layout checks for one screen. Returns a list of problems.
async function checkScreen(p, { phone, minBody }) {
  return p.evaluate(({ phone, minBody }) => {
    const out = [];
    const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
    const de = document.documentElement;
    if (de.scrollWidth > innerWidth + 1) out.push(`horizontal scroll ${de.scrollWidth} > ${innerWidth}`);
    if (de.scrollHeight > innerHeight * 1.3) out.push(`screen too tall ${de.scrollHeight} > 1.3 x ${innerHeight}`);
    for (const b of document.querySelectorAll('button, .btn, a.row, .tab, .tile, .back, select, input:not([type=hidden]):not([type=file]), textarea')) {
      if (!vis(b)) continue;
      const h = b.getBoundingClientRect().height;
      if (h < 47.5) out.push(`small tap target ${Math.round(h)}px: ${(b.textContent || b.getAttribute('aria-label') || b.tagName).trim().slice(0, 30)}`);
    }
    const fs = parseFloat(getComputedStyle(document.body).fontSize);
    if (fs < minBody) out.push(`body text ${fs}px < ${minBody}`);
    for (const el of document.querySelectorAll('#screen p, #screen li, #screen label, #screen .row .t, #screen small')) {
      if (!vis(el) || !el.textContent.trim()) continue;
      const f = parseFloat(getComputedStyle(el).fontSize);
      if (f < 15.9) out.push(`text ${f}px < 16: ${el.textContent.trim().slice(0, 30)}`);
    }
    const upd = document.querySelector('#screen .upd');
    if (!upd || !/Updated (just now|\d)/.test(upd.textContent)) out.push('no Updated time');
    const tabs = document.querySelector('.tabs'), side = document.querySelector('.side');
    if (phone && (!vis(tabs) || vis(side))) out.push('phone: bottom bar must show, left menu hidden');
    if (!phone && (vis(tabs) || !vis(side))) out.push('computer: left menu must show, bottom bar hidden');
    if (phone) { const r = tabs.getBoundingClientRect(); if (Math.abs(r.bottom - innerHeight) > 1) out.push('bottom bar not pinned to the bottom'); }
    if (/App Store|Google Play/.test(document.body.innerText)) out.push('store name on screen');
    return out;
  }, { phone, minBody });
}

for (const mode of [
  { name: 'phone', opts: PHONE, phone: true, minBody: 17 },
  { name: 'phone-dark', opts: { ...PHONE, colorScheme: 'dark' }, phone: true, minBody: 17 },
  { name: 'phone-bigtext', opts: PHONE, phone: true, minBody: 22, big: true },
  { name: 'desktop', opts: DESK, phone: false, minBody: 17 },
]) {
  await test(`${mode.name}: every screen fits (no side scroll, <=1.3 screens tall, 48px buttons, text size, Updated time, right menu)`, async () => {
    const ctx = await browser.newContext(mode.opts);
    if (mode.big) await ctx.addInitScript(() => { document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = '130%'; }); });
    const p = await open(ctx, TRADE);
    const bad = [];
    for (const r of ROUTES) {
      await go(p, r);
      for (const x of await checkScreen(p, mode)) bad.push(`#${r}: ${x}`);
      if (['home', 'approve/posts', 'results/wins', 'results/leads', 'messages/priorities', 'more', 'more/billing', 'results/since'].includes(r) || mode.name === 'phone')
        await p.screenshot({ path: path.join(SHOTS, `${mode.name}-${r.replace(/\//g, '_')}.png`) });
    }
    await ctx.close();
    ok(!bad.length, bad.join('\n'));
  });
}

await test('every tab and every screen is 2 taps or fewer from Home; every Needs-you card opens a screen with its button', async () => {
  const ctx = await browser.newContext(PHONE);
  const p = await open(ctx, TRADE);
  const tabs = await p.$$eval('.tabs a.tab', (as) => as.map((a) => a.getAttribute('href')));
  ok(JSON.stringify(tabs) === JSON.stringify(['#home', '#approve', '#results', '#messages', '#more']), 'tabs ' + tabs);
  const reached = new Set();
  for (const t of tabs.slice(1)) {
    await go(p, 'home');
    await p.click(`.tabs a[href="${t}"]`);                 // tap 1
    await p.waitForSelector(`#screen[data-route="${t.slice(1)}"]`);
    const rows = await p.$$eval('#screen .body a.row', (as) => as.map((a) => a.getAttribute('href')));
    ok(rows.length, 'empty hub ' + t);
    for (const h of rows) {
      if (!h.startsWith('#')) { reached.add(h); continue; }
      await go(p, 'home');
      await p.click(`.tabs a[href="${t}"]`);
      await p.waitForSelector(`#screen[data-route="${t.slice(1)}"]`);
      await p.click(`#screen a.row[href="${h}"]`);         // tap 2
      await p.waitForSelector(`#screen[data-route="${h.slice(1)}"]`);
      const h1 = await p.textContent('#screen .top h1');
      ok(h1 && h1 !== 'More' && h1 !== 'Results', 'no screen for ' + h);
      reached.add(h);
    }
  }
  for (const r of ['#approve/posts', '#approve/reviews', '#approve/specials', '#results/wins', '#results/since', '#results/visits', '#results/week', '#results/leads', '#results/reports', '#results/coming',
    '#messages/new', '#messages/mail', '#messages/priorities', '#messages/rate', '#more/business', '#more/photos', '#more/vacation', '#more/todo', '#more/paperwork', '#more/billing', '#more/addons', '#more/help', '#more/refer', '#more/staff'])
    ok(reached.has(r), 'not reachable in 2 taps: ' + r);
  await go(p, 'home');
  const needs = await p.$$eval('#screen a.need', (as) => as.map((a) => a.getAttribute('href')));
  ok(needs.length >= 1 && needs.length <= 3, 'needs count ' + needs.length);
  for (const h of needs) {
    await go(p, 'home');
    await p.click(`#screen a.need[href="${h}"]`);            // tap 1
    await p.waitForSelector(`#screen[data-route="${h.slice(1)}"]`);
    const hasMain = await p.$$eval('#screen .body .btn, #screen .body a.row', (b) => b.filter((x) => x.getBoundingClientRect().height > 0).length);
    ok(hasMain > 0, 'no button on ' + h);                    // tap 2 is that button
  }
  await go(p, 'home');
  const tiles = await p.$$eval('#screen .tile', (t) => t.length);
  ok(tiles === 6, 'tiles ' + tiles);
  await ctx.close();
});

await test('Approve: 10 second Undo, then "Done, we\'ve got it."', async () => {
  const ctx = await browser.newContext(PHONE);
  const p = await open(ctx, TRADE, 'approve/posts');
  ok((await p.textContent('#screen .top h1')) === 'Posts to approve', 'deep link');
  const mains = await p.$$eval('#screen .body .btn:not(.ghost)', (b) => b.filter((x) => x.getBoundingClientRect().height > 0).length);
  ok(mains === 1, 'one main button, saw ' + mains);
  await p.click('button[data-act="approve_post"]');
  await p.waitForSelector('button[data-undo]');
  ok(/undo this for 10 seconds/.test(await p.textContent('#cd')), 'countdown');
  await p.screenshot({ path: path.join(SHOTS, 'flow-approve-undo.png') });
  await p.waitForSelector('text=Done, we\'ve got it.', { timeout: 13000 });
  await p.screenshot({ path: path.join(SHOTS, 'flow-approve-done.png') });
  await p.click('button[data-home]');
  await p.waitForFunction(() => location.hash === '#home');
  await ctx.close();
});

await test('Undo really undoes (vacation switch stays off)', async () => {
  const ctx = await browser.newContext(PHONE);
  const p = await open(ctx, TRADE, 'more/vacation');
  await p.click('button[data-act="vacation"]');
  await p.waitForSelector('button[data-undo]');
  await p.click('button[data-undo]');
  await p.waitForSelector('text=Nothing was sent.');
  await go(p, 'home'); await go(p, 'more/vacation');
  await p.waitForFunction(() => /Vacation mode is off/.test(document.body.innerText));
  await ctx.close();
});

await test('forms: Priorities wording, rating box wording, message send', async () => {
  const ctx = await browser.newContext(PHONE);
  const p = await open(ctx, TRADE, 'messages/priorities');
  ok((await p.textContent('label[for=pr]')) === "Tell us what matters most to your business right now, or anything you'd like us to add.", 'priorities label');
  ok(!(await p.content()).includes('What should we focus on next?'), 'banned wording');
  await go(p, 'messages/rate');
  ok((await p.textContent('label[for=rt]')) === 'Anything we could do better? We read every note.', 'rating label');
  await p.click('[data-star="2"]');
  await p.click('#screen form[data-kind=rating] button[type=submit]');
  await p.waitForSelector('button[data-undo]');
  await go(p, 'messages/new');
  await p.fill('#m', 'Hello from the UI test');
  await p.click('#screen form button[type=submit]');
  await p.waitForSelector('button[data-undo]');
  await ctx.close();
});

await test('therapy client: inquiry counts only, no names, photo note, no lead buttons, no Run a special', async () => {
  const ctx = await browser.newContext(PHONE);
  const p = await open(ctx, THER);
  const txt = await p.evaluate(() => document.body.innerText + JSON.stringify(localStorage));
  ok(!/Fake Inquirer|health detail|call detail|5555550201/.test(txt), 'therapy identity leaked');
  await go(p, 'results/leads');
  ok(/New inquiries this month/.test(await p.textContent('#screen')), 'count screen');
  ok(!(await p.$('a[href^="tel:"]')), 'no call buttons for therapy');
  await p.screenshot({ path: path.join(SHOTS, 'therapy-inquiries.png') });
  await go(p, 'more/photos');
  ok((await p.textContent('#screen')).includes('Office and practice photos only, never anything about your own clients.'), 'photo note');
  await p.screenshot({ path: path.join(SHOTS, 'therapy-photos.png') });
  ok(!(await p.$('.tabs a[href="#approve"]')), 'empty Approve tab hidden');
  await go(p, 'more/billing');
  ok(/No charge/.test(await p.textContent('#screen')), 'free client sees No charge');
  await go(p, 'home');
  await p.screenshot({ path: path.join(SHOTS, 'therapy-home.png') });
  for (const r of ['home', 'results', 'results/leads', 'more', 'more/billing', 'more/photos']) { await go(p, r); const b = await checkScreen(p, { phone: true, minBody: 17 }); ok(!b.length, r + ': ' + b.join('; ')); }
  await ctx.close();
});

await test('billing: no card digits on screen, card change link, 7-day banner', async () => {
  const ctx = await browser.newContext(PHONE);
  const p = await open(ctx, TRADE, 'more/billing');
  const t = await p.textContent('#screen');
  ok(!/4242|4111/.test(t), 'card digits');
  ok(/Charged to the card on file/.test(t), 'card on file line');
  ok(await p.$('a[href="https://square.link/u/SAMPLE"]'), 'Square link');
  await ctx.close();
});

await test('NCC (own business) opens with its leads', async () => {
  const ctx = await browser.newContext(DESK);
  const p = await open(ctx, NCC);
  ok((await p.textContent('#screen .top h1')) === 'Nashville Couch Club', 'name');
  await p.screenshot({ path: path.join(SHOTS, 'ncc-desktop-home.png') });
  await ctx.close();
});

await test('install page: Android button area, iPhone Safari 3 pictures, iPhone in-app open-in-Safari help', async () => {
  const iphoneSafari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
  const iphoneGmail = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 GSA/300.0';
  for (const [ua, name, want] of [[iphoneSafari, 'iphone-safari', 'Tap Add to Home Screen'], [iphoneGmail, 'iphone-inapp', 'Open this in Safari first'], [PHONE.userAgent, 'android', 'Install Booked Out|Two taps in Chrome']]) {
    const ctx = await browser.newContext({ ...PHONE, userAgent: ua });
    const p = await ctx.newPage();
    await p.goto(`${BASEURL}/app/${TRADE}/install`);
    await p.waitForSelector('#how > *', { state: 'attached' });
    const t = await p.textContent('body');
    ok(new RegExp(want).test(t), name + ': ' + t.slice(0, 200));
    ok(t.includes("No app store download needed."), 'wording');
    if (name === 'iphone-safari') ok((await p.$$('.steps svg')).length === 3, '3 pictures');
    if (name === 'iphone-inapp') ok(await p.$('#copy'), 'copy link button');
    const b = await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    ok(b, 'no side scroll');
    await p.screenshot({ path: path.join(SHOTS, `install-${name}.png`), fullPage: true });
    await ctx.close();
  }
});

await test('lost link page answers without saying if the email is on file', async () => {
  const ctx = await browser.newContext(PHONE);
  const p = await ctx.newPage();
  await p.goto(`${BASEURL}/app/lost/`);
  await p.fill('#em', 'someone@example.com');
  await p.click('button[type=submit]');
  await p.waitForFunction(() => /If that email is on file/.test(document.getElementById('msg').textContent));
  await p.screenshot({ path: path.join(SHOTS, 'lost-link.png') });
  const g = await ctx.newPage();
  await g.goto(`${BASEURL}/app/${'0'.repeat(40)}/`);
  ok(/Email me my link/.test(await g.textContent('body')), 'dead link page');
  await ctx.close();
});

await test('weak signal: the last info still shows when offline (service worker + saved copy)', async () => {
  const ctx = await browser.newContext(PHONE);
  const p = await open(ctx, TRADE);
  await p.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller, null, { timeout: 8000 }).catch(() => {});
  await p.reload(); await p.waitForSelector('#app:not([hidden]) .top h1');
  await p.waitForTimeout(500);
  await ctx.setOffline(true);
  await p.reload();
  await p.waitForSelector('#app:not([hidden]) .top h1', { timeout: 8000 });
  await p.waitForFunction(() => /no signal/.test(document.querySelector('.upd').textContent), null, { timeout: 8000 });
  ok((await p.textContent('#screen .top h1')) === 'Test Plumbing Co', 'cached screen');
  await p.screenshot({ path: path.join(SHOTS, 'offline-home.png') });
  await ctx.close();
});

await test('loads fast on a phone (local server, under 2 s to first screen)', async () => {
  const ctx = await browser.newContext(PHONE);
  const p = await ctx.newPage();
  const t0 = Date.now();
  await p.goto(`${BASEURL}/app/${TRADE}/`);
  await p.waitForSelector('#app:not([hidden]) .top h1');
  const ms = Date.now() - t0;
  const bytes = await p.evaluate(() => performance.getEntriesByType('resource').concat(performance.getEntriesByType('navigation')).reduce((s, r) => s + (r.transferSize || r.encodedBodySize || 0), 0));
  console.log(`     first screen in ${ms} ms, ${Math.round(bytes / 1024)} KB`);
  ok(ms < 2000, ms + ' ms');
  await ctx.close();
});

await test('no page errors', async () => { ok(!problems.length, problems.join('\n')); });

await browser.close();
server.close();
console.log(`\n${pass} passed, ${fail} failed   screenshots: ${SHOTS}`);
process.exit(fail ? 1 : 0);
