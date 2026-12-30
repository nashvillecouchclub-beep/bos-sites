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
const NEW = `"Good question. Call (615) 821-1607 now, or email rickey@getbookedoutsolutions.com and we'll write back."`;
for (const f of ['assets/booker.js', 'assets/app.js']) {
  ok(read(f).split(`[/./, ${NEW}]`).length === 2, f + ': catch-all answer gives the phone number and email');
  ok(!/full brain|when the site goes live/i.test(read(f)), f + ': the old "goes live" answer is gone');
}
// The phone chat window sits N px up from the bottom, so its height must leave that room plus a gap at the top.
const css = read('assets/theme.css'), ph = /@media\(max-width:760px\)\{[^\n]*\.bk-panel\{bottom:(\d+)px;[^}]*max-height:min\(640px,calc\(100svh - (\d+)px\)\)/.exec(css);
ok(ph && +ph[2] >= +ph[1] + 8, 'phone chat window height is capped to the screen');
const dk = /\.bk-panel\{position:fixed;right:18px;bottom:(\d+)px;[^}]*calc\(100svh - (\d+)px\)/.exec(css);
ok(dk && +dk[2] >= +dk[1] + 8, 'desktop chat window height is capped to the screen');
ok(css.includes('.bk-head,.bk-call,.bk-row,.bk-fine{flex:none}.bk-log{min-height:0}'), 'only the messages shrink');
console.log(n + ' passed');
