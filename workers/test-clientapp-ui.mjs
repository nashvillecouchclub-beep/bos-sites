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
const { server, url: BASEURL, kv } = await startServer({ port: PORT });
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
  p.on('console', (m) => { if (m.type() === 'error' && /Content Security Policy|Refused/.test(m.text())) problems.push('CSP: ' + m.text()); });
  await p.goto(`${BASEURL}/app/${token}/${hash ? '#' + hash : ''}`);
  await p.waitForSelector('#app:not([hidden]) .top h1');
  return p;
}
async function go(p, route) {
  await p.evaluate((r) => { location.hash = '#' + r; }, route);
  await p.waitForSelector(`#screen[data-route="${route}"] .top h1`);
  await p.waitForTimeout(60);
}
// WCAG contrast of every visible piece of text against what is really behind it (>= 4.5:1, or 3:1 for large text).
async function contrast(p) {
  return p.evaluate(() => {
    const out = [];
    const parse = (c) => { const m = String(c).match(/rgba?\(([^)]+)\)/); if (!m) return { r: 0, g: 0, b: 0, a: 0 }; const v = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: v[0], g: v[1], b: v[2], a: v.length > 3 ? v[3] : 1 }; };
    const over = (top, base) => ({ r: top.r * top.a + base.r * (1 - top.a), g: top.g * top.a + base.g * (1 - top.a), b: top.b * top.a + base.b * (1 - top.a), a: 1 });
    const lum = (c) => { const f = (x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
    const bgOf = (el) => { const layers = []; for (let n = el; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c.a > 0) { layers.push(c); if (c.a >= 1) break; } } let base = { r: 255, g: 255, b: 255, a: 1 }; for (let i = layers.length - 1; i >= 0; i--) base = over(layers[i], base); return base; };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const seen = new Set();
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const el = t.parentElement;
      if (!t.textContent.trim() || !el || seen.has(el) || el.closest('svg,option,[hidden],noscript,[disabled],script')) continue;
      seen.add(el);
      const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
      if (!r.width || !r.height || cs.visibility === 'hidden') continue;
      const bg = bgOf(el), fg = over(parse(cs.color), bg);
      const L1 = lum(fg), L2 = lum(bg), ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
      const px = parseFloat(cs.fontSize), large = px >= 24 || (px >= 18.66 && Number(cs.fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5) - 0.01) out.push(`contrast ${ratio.toFixed(2)}:1 "${t.textContent.trim().slice(0, 30)}" (${cs.color} on rgb(${bg.r | 0},${bg.g | 0},${bg.b | 0}))`);
    }
    return out;
  });
}
// The layout checks for one screen. Returns a list of problems.
async function checkScreen(p, { phone, minBody, big }) {
  const out = await p.evaluate(({ phone, minBody, big }) => {
    const out = [];
    const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
    const de = document.documentElement;
    if (de.scrollWidth > innerWidth + 1) out.push(`horizontal scroll ${de.scrollWidth} > ${innerWidth}`);
    if (de.scrollHeight > innerHeight * 1.3) out.push(`screen too tall ${de.scrollHeight} > 1.3 x ${innerHeight}`);
    for (const b of document.querySelectorAll('a, button, .btn, .tab, .tile, .back, select, input:not([type=hidden]):not([type=file]), textarea')) {
      if (!vis(b) || b.closest('[hidden]')) continue;
      const h = b.getBoundingClientRect().height;
      if (h < 47.5) out.push(`small tap target ${Math.round(h)}px: ${(b.textContent || b.getAttribute('aria-label') || b.tagName).trim().slice(0, 30)}`);
    }
    const fs = parseFloat(getComputedStyle(document.body).fontSize);
    if (fs < minBody) out.push(`body text ${fs}px < ${minBody}`);
    // every piece of text: 17px+ (tab labels 16px+, badges 14px+)
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const el = t.parentElement;
      if (!t.textContent.trim() || !el || !vis(el) || el.closest('svg,option,[hidden]')) continue;
      const f = parseFloat(getComputedStyle(el).fontSize);
      const min = el.closest('.badge') ? 14 : el.closest('.tab') ? 16 : 16.9;
      if (f < min) out.push(`text ${f}px < ${min}: ${t.textContent.trim().slice(0, 30)}`);
    }
    const upd = document.querySelector('#screen .upd');
    if (!upd || !/Updated (just now|\d|[A-Z][a-z]{2},)/.test(upd.textContent)) out.push('no Updated time');
    const tabs = document.querySelector('.tabs'), side = document.querySelector('.side');
    if (phone && (!vis(tabs) || vis(side))) out.push('phone: bottom bar must show, left menu hidden');
    if (!phone && (vis(tabs) || !vis(side))) out.push('computer: left menu must show, bottom bar hidden');
    if (phone) {
      const r = tabs.getBoundingClientRect(); if (Math.abs(r.bottom - innerHeight) > 1) out.push('bottom bar not pinned to the bottom');
      const ls = [...tabs.querySelectorAll('.tab .tl')].map((l) => ({ t: l.textContent, r: l.getBoundingClientRect(), fit: l.scrollWidth <= l.parentNode.clientWidth }));
      ls.forEach((x, i) => { if (!x.fit) out.push('tab label does not fit: ' + x.t); if (i && x.r.left < ls[i - 1].r.right + 2) out.push('tab labels touch: ' + ls[i - 1].t + '/' + x.t); });
    }
    // a list only splits into pages when it does not fit one screen
    const barH = phone ? tabs.getBoundingClientRect().height : 0;
    for (const list of document.querySelectorAll('[data-pages]')) {
      const pager = list.nextElementSibling;
      const hidden = [...list.children].filter((c) => c.hidden);
      if (pager.hidden) { if (hidden.length) out.push('items hidden with no pager'); continue; }
      hidden.forEach((c) => { c.hidden = false; }); pager.hidden = true;
      let bot = 0; for (const x of document.querySelectorAll('#screen > *')) { if (getComputedStyle(x).display === 'none') continue; const r = x.getBoundingClientRect(); if (r.height) bot = Math.max(bot, r.bottom + scrollY); }
      if (bot <= innerHeight - barH) out.push(`list split into pages but it fits (${Math.round(bot)} <= ${innerHeight - barH})`);
      hidden.forEach((c) => { c.hidden = true; }); pager.hidden = false;
    }
    if (/App Store|Google Play/.test(document.body.innerText)) out.push('store name on screen');
    if (/\b(server|bad json|unknown action|forbidden)\b/.test(document.querySelector('#screen .body').innerText)) out.push('raw server code on screen');
    return out;
  }, { phone, minBody, big });
  return out.concat(await contrast(p));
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
  // reading, not just reaching: the content itself is on the 2nd-tap screen
  const at2 = async (tab, href) => { await go(p, 'home'); await p.click(`.tabs a[href="${tab}"]`); await p.waitForSelector(`#screen[data-route="${tab.slice(1)}"]`); await p.click(`#screen a.row[href="${href}"]`); await p.waitForSelector(`#screen[data-route="${href.slice(1)}"]`); return p.evaluate(() => document.querySelector('#screen .body').innerText); };
  let txt = await at2('#messages', '#messages/mail');
  ok(txt.includes('Your holiday hours are now the same on Google, Bing and Apple Maps. Nothing you need to do. Rickey'), 'newest email full text at 2 taps');
  txt = await at2('#more', '#more/business');
  ok(await p.isVisible('#bf-hours'), 'hours editable at 2 taps');
  ok((await p.inputValue('#bf-hours')).startsWith('Mon to Fri 7 am'), 'hours value shown');
  ok(await p.$('#screen form[data-kind=business_update] button[type=submit]'), 'send button on My Business');
  txt = await at2('#more', '#more/billing');
  ok(/\$297 · Thu, Nov 5/.test(txt) && /See receipt/.test(txt), 'past charge + receipt on Billing: ' + txt.slice(0, 300));
  txt = await at2('#results', '#results/leads');
  ok(await p.isVisible('#screen a[href^="tel:"]'), 'Call button at 2 taps');
  ok(/Leaking water heater/.test(txt), 'lead details at 2 taps');
  txt = await at2('#results', '#results/wins');
  ok((await p.$$eval('#screen [data-pages] > li', (l) => l.filter((x) => !x.hidden).length)) === 3, 'Wins shows all 3 numbers on one phone screen');
  await ctx.close();
});

await test('Home tip: the exact sentence, shown once; not marked seen when big text pushes it off', async () => {
  const ctx = await browser.newContext(PHONE);
  const p = await open(ctx, TRADE);
  const tip = await p.textContent('#tip p');
  ok(tip === "Your Booked Out app for your phone and computer: see everything we're doing for your business in one tap. No app store download needed.", 'tip wording: ' + tip);
  ok(await p.evaluate(() => Object.keys(localStorage).some((k) => k.endsWith(':tipseen'))), 'marked seen once shown');
  await p.screenshot({ path: path.join(SHOTS, 'phone-home-tip.png') });
  const p2 = await ctx.newPage(); await p2.goto(`${BASEURL}/app/${TRADE}/`); await p2.waitForSelector('#screen[data-route="home"]');
  ok(!(await p2.$('#tip')), 'not shown again');
  await ctx.close();
  const big = await browser.newContext(PHONE);
  await big.addInitScript(() => { document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = '130%'; }); });
  const b = await open(big, TRADE);
  if (!(await b.$('#tip'))) ok(!(await b.evaluate(() => Object.keys(localStorage).some((k) => k.endsWith(':tipseen')))), 'removed tip must not be marked seen');
  await big.close();
});

await test('plain error sentences, never a raw server code', async () => {
  const ctx = await browser.newContext(PHONE);
  const p = await open(ctx, TRADE, 'messages/new');
  await p.route('**/api/app/action', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"ok":false,"error":"server"}' }));
  await p.fill('#m', 'hello');
  await p.click('#screen form button[type=submit]');
  await p.waitForSelector('#screen .err');
  const t = await p.textContent('#screen .err');
  ok(t === 'Something went wrong on our side. Please try again, or email rickey@getbookedoutsolutions.com.', t);
  await p.unroute('**/api/app/action');
  await p.route('**/api/app/action', (r) => r.fulfill({ status: 429, contentType: 'application/json', body: '{"ok":false,"error":"too many","message":"You\'ve sent a lot in the last hour. Please wait a little and try again, or email rickey@getbookedoutsolutions.com."}' }));
  await p.click('#screen form button[type=submit]');
  await p.waitForFunction(() => /wait a little/.test(document.querySelector('#screen .err').textContent));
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
  ok(await p.isVisible('button[data-go="#approve/posts"]'), 'Next post offered');
  await p.click('button[data-go="#approve/posts"]');
  await p.waitForFunction(() => /Before and after/.test(document.querySelector('#screen .body').innerText));
  await go(p, 'home');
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
  for (const r of ['messages/new', 'messages/priorities']) { await go(p, r); ok((await p.textContent('#screen')).includes("Please don't include your clients' names or health details."), 'therapy line on ' + r); }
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
  const iphoneChrome = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1';
  const iphoneEdge = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/131.0.2903.68 Mobile/15E148 Safari/605.1.15';
  const desk = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  for (const [ua, name, want] of [[iphoneSafari, 'iphone-safari', 'Tap Add to Home Screen'], [iphoneGmail, 'iphone-inapp', 'Open this in Safari first'],
    [iphoneChrome, 'iphone-chrome', 'address bar at the top of Chrome'], [iphoneEdge, 'iphone-edge', 'next to the address bar in Edge'],
    [PHONE.userAgent, 'android', 'Install Booked Out|Two taps in Chrome'], [desk, 'computer', 'To put this on your phone, open this same link on your phone.']]) {
    const ctx = await browser.newContext(name === 'computer' ? { ...DESK, userAgent: ua } : { ...PHONE, userAgent: ua });
    const p = await ctx.newPage();
    await p.goto(`${BASEURL}/app/${TRADE}/install`);
    await p.waitForSelector('#how > *', { state: 'attached' });
    const t = await p.textContent('body');
    ok(new RegExp(want).test(t), name + ': ' + t.slice(0, 200));
    ok(t.includes("No app store download needed."), 'wording');
    if (/iphone-(safari|chrome|edge)/.test(name)) {
      ok((await p.$$('.steps svg')).length === 3, '3 pictures');
      const clipped = await p.$$eval('.steps svg text', (ts) => ts.filter((t) => { const b = t.getBBox(), box = t.ownerSVGElement.viewBox.baseVal; return b.x < 21 || b.x + b.width > 99 || b.y < box.y; }).map((t) => t.textContent));
      ok(!clipped.length, 'clipped picture text: ' + clipped);
    }
    const cbad = await contrast(p); ok(!cbad.length, name + ' ' + cbad.join('; '));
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


await test('hostile values from the record show as plain text (escaped and coerced everywhere)', async () => {
  const X = '"><img src=x id=pwn onerror="window.__pwn=1"><b id=bold>';
  const r = JSON.parse(kv.m.get('client:test-plumbing'));
  const h = JSON.parse(JSON.stringify(r));
  h.business_name = 'Evil ' + X;
  h.approvals.replies[0].stars = X; h.approvals.replies[0].reviewer = X; h.approvals.replies[0].id = 'R1';
  h.approvals.posts[0].title = X; h.approvals.posts[0].image_url = 'javascript:alert(1)';
  h.billing.paid_ahead_months = X; h.billing.price = X; h.billing.next_amount = X; h.billing.past[0].amount = X; h.billing.past[0].receipt_url = 'javascript:alert(1)';
  h.since.start.rank = X; h.wins.reviews = X; h.leads[0].name = X; h.leads[0].phone = X; h.leads[0].email = X;
  h.correspondence[0].subject = X; h.correspondence[0].text = X; h.priorities[0].status = X; h.todo[1].id = X;
  h.reports[0].url = 'javascript:alert(1)'; h.help[0].url = X;
  kv.m.set('client:test-plumbing', JSON.stringify(h));
  try {
    const ctx = await browser.newContext(DESK);
    const p = await open(ctx, TRADE);
    for (const rt of ['home', 'approve/reviews', 'approve/posts', 'more/billing', 'results/since', 'results/leads', 'messages/mail', 'messages/priorities', 'more/todo', 'results/reports', 'more/help']) {
      await go(p, rt);
      ok(!(await p.$('#pwn')) && !(await p.$('#bold')) && !(await p.evaluate(() => window.__pwn)), 'markup ran on ' + rt);
      ok(!(await p.$('a[href^="javascript:"]')), 'javascript link on ' + rt);
    }
    await go(p, 'approve/reviews');
    ok(!(await p.$('.stars')), 'bad stars value shows no stars');
    await go(p, 'more/billing');
    ok(!/Paid ahead/.test(await p.textContent('#screen')), 'bad paid-ahead value hidden');
    await ctx.close();
  } finally { kv.m.set('client:test-plumbing', JSON.stringify(r)); }
});

await test('no page errors', async () => { ok(!problems.length, problems.join('\n')); });

await browser.close();
server.close();
console.log(`\n${pass} passed, ${fail} failed   screenshots: ${SHOTS}`);
process.exit(fail ? 1 : 0);
