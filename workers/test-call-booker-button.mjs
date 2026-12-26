// "Call Booker now" button in the website chat (Dec 26 2026). No network, no browser. Run: node workers/test-call-booker-button.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const S = new URL('../sites/getbookedoutsolutions.com/', import.meta.url);
const read = (f) => readFileSync(new URL(f, S), 'utf8');
let n = 0; const ok = (c, m) => { assert(c, m); n++; console.log('ok', m); };
const links = {};
for (const f of ['assets/booker.js', 'assets/app.js']) {
  const all = read(f).match(/<a class="bk-call".*?<\/a>/g) || [];
  ok(all.length === 1, f + ': exactly one call button');
  const a = links[f] = all[0], text = a.replace(/<[^>]*>/g, '');
  ok(/ href="tel:\+16158211607"/.test(a), f + ': plain tel: link to (615) 821-1607');
  ok(text === 'Call Booker now: (615) 821-1607', f + ': exact words');
  ok(!/\b(AI|new|launch\w*)\b/i.test(text), f + ': does not lead with AI, no "new" or "launch"');
  ok(!/onclick|data-|javascript:/i.test(a), f + ': no script or tracking on the link');
  const src = read(f); ok(src.indexOf('class="bk-head"') < src.indexOf(a) && src.indexOf(a) < src.indexOf('id="bk-log"'), f + ': sits between the chat header and the messages');
}
ok(links['assets/booker.js'] === links['assets/app.js'], 'the source file and the file the pages load carry the same button');
ok(read('index.html').includes('tel:+16158211607'), 'same number the site already shows');
console.log(n + ' passed');
