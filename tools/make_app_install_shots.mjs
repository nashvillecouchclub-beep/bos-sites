// Screenshots for the "Put the Booked Out app on your phone" guide (help/app_install/).
// Uses the local preview (workers/clientapp-devserver.mjs) with the FAKE test client "Test Plumbing Co" only, LIVE off,
// no network. Uses the installed Playwright + Chromium (does not install anything).
// Run: node tools/make_app_install_shots.mjs  then  python3 tools/make_guides.py  then  python3 tools/make_manifest.py
// Raw PNGs go to the scratch folder given as argv[2] (default ../app-install-shots, outside the repo); the compressed
// .webp files (under ~150 KB each) are written by the Python step at the end into sites/.../help/app_install/.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startServer } from '../workers/clientapp-devserver.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const RAW = path.resolve(process.argv[2] || path.join(here, '..', '..', 'app-install-shots'));
const OUT = path.join(here, '..', 'sites', 'getbookedoutsolutions.com', 'help', 'app_install');
fs.mkdirSync(RAW, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });

const TOKEN = '7e57000000000000000000000000000000000001'; // fake test client (workers/clientapp-fixtures.json)
const IPHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1' };
const IPHONE_EMAIL = { ...IPHONE, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 GSA/300.0' };
const ANDROID = { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2,
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' };
const ANDROID_EMAIL = { ...ANDROID, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36' };

const SHOTS = [
  ['iphone-1-open-link', IPHONE, `/app/${TOKEN}/`, '#app:not([hidden]) #tip'],
  ['iphone-2-safari-steps', IPHONE, `/app/${TOKEN}/install`, '#how .steps'],
  ['android-1-open-link', ANDROID, `/app/${TOKEN}/`, '#app:not([hidden]) #tip'],
  ['android-2-chrome-steps', ANDROID, `/app/${TOKEN}/install`, '#how > *'],
  ['iphone-3-email-app', IPHONE_EMAIL, `/app/${TOKEN}/install`, '#copy'],
  ['android-3-email-app', ANDROID_EMAIL, `/app/${TOKEN}/install`, '#copy'],
];

const { server, url } = await startServer({ port: 8796 });
const browser = await chromium.launch();
try {
  for (const [name, ctxOpts, route, sel] of SHOTS) {
    const ctx = await browser.newContext(ctxOpts);
    const p = await ctx.newPage();
    await p.goto(url + route);
    await p.waitForSelector(sel, { state: 'attached' });
    // show the real site address, not the local preview's, and no token, in the picture
    await p.evaluate(() => document.querySelectorAll('.linkbox').forEach((el) => { el.textContent = 'https://getbookedoutsolutions.com/app/your-private-link/'; }));
    await p.waitForTimeout(400);
    await p.screenshot({ path: path.join(RAW, name + '.png') });
    await ctx.close();
    console.log('shot:', name);
  }
} finally {
  await browser.close();
  server.close();
}

// Compress to webp, 600 px wide, quality stepped down until the file is under 150 KB.
execFileSync('python3', ['-c', `
import os, sys
from PIL import Image
raw, out = sys.argv[1], sys.argv[2]
for f in sorted(os.listdir(raw)):
    if not f.endswith('.png'): continue
    im = Image.open(os.path.join(raw, f)).convert('RGB')
    im = im.resize((600, round(im.height * 600 / im.width)), Image.LANCZOS)
    dst = os.path.join(out, f[:-4] + '.webp')
    for q in (80, 70, 60, 50):
        im.save(dst, 'WEBP', quality=q, method=6)
        if os.path.getsize(dst) < 150000: break
    print('image:', os.path.relpath(dst), im.size, os.path.getsize(dst) // 1024, 'KB')
`, RAW, OUT], { stdio: 'inherit' });
