// Booked Out Solutions - client answers worker "bookedout-answers" (Nov 15 2026).
// Saves every tap from a client's one-tap page at getbookedoutsolutions.com/c/<token>/.
// Netlify proxies /api/client-answer* on our domain to this worker, so clients only ever see our domain.
// Routes:
//   POST /api/client-answer        {token, answers:[{item, answer, note}], test?}  -> saves, returns {saved:true}
//   POST /api/client-answer        {token, question:{item|'_general', note}}       -> saves a question (not an answer)
//   GET  /api/client-answer/state?t=<token>                                         -> that page's saved answers
// Card price30 (kind "price", B13 Dec 13): answer must be exactly 'Too high' | 'Fair' | 'Too low'; note optional, max 300 chars.
// Storage (KV binding KV):
//   page:<token>          the page register (written by the weekly client-pages task through the Cloudflare API)
//                         {client, client_name, week, created, items:{<id>:{title, choices?}}}
//   ans:<token>:<item>    latest answer {client, token, item, title, answer, note, time}
//   log:<iso>:<token>:<item>  one row per tap (90 days), for the weekly task's read-and-act pass
//   agg:<token>           all answers for the page in one key (fast, no list() lag)
//   fin:<token>           time the page was finished (every item answered)
//   q:<token>             questions the client typed [{id,item,title,note,time}] (item '_general' = page-level); never answers
//   qlog:<time>:<token>   one row per question (90 days)
//   test:<token>          the TEST save done at deploy (never a client answer)
//   html:<token>          the page itself (built by tools/make_client_page.py)
//   src:<token>           OPTIONAL (Dec 13 2026): repo path of the page file, e.g. clients/pages/sarah-barre-harrison-2026-12-01.html.
//                         When set, the page html and its register (<same name>.register.json) are read from bos-sites main
//                         (public repo, raw.githubusercontent.com), so a merged PR is live with no KV write. Register items from
//                         the repo are added on top of page:<token> (KV items are kept, repo wins on the same id). If GitHub can't
//                         be reached, the old html:/page: keys are used. agg:/q:/ans: are never touched by this.
//   alert:last            result of the last alert email (when ALERT_TO is set)
// Alert email: optional (env.ALERT_TO via FormSubmit). OFF since Nov 15: FormSubmit rate-limits Worker IPs (429).
// Alerts are sent by the client-pages scheduled task instead. No secrets in this file. Nothing here sends anything to a client.

const TOKEN = /^[a-f0-9]{32,64}$/;
const ITEM = /^[a-z0-9][a-z0-9-]{0,60}$/;
const BASE = ['approved', 'change', 'done', 'help'];
const SRC = /^clients\/pages\/[a-z0-9][a-z0-9-]{0,80}\.html$/;
const RAW = 'https://raw.githubusercontent.com/nashvillecouchclub-beep/bos-sites/main/';
const API = 'https://api.github.com/repos/nashvillecouchclub-beep/bos-sites/contents/';

// Repo-backed page (Dec 13): returns {html, page} with KV fallback.
async function getSrc(env, token) {
  const src = await env.KV.get('src:' + token);
  return src && SRC.test(src) ? src : null;
}
// env.GITHUB_TOKEN (optional secret, read-only on this one repo): lets the page load once the repo is private (Dec 22).
// Not cached, because the answer is private. No token, or the token fails: the old public address is tried.
async function rawGet(env, path, fresh) {
  if (env.GITHUB_TOKEN) {
    try {
      const r = await fetch(API + path + '?ref=main', { headers: { Authorization: 'Bearer ' + env.GITHUB_TOKEN, Accept: 'application/vnd.github.raw+json', 'User-Agent': 'bookedout-answers', 'X-GitHub-Api-Version': '2022-11-28' }, redirect: 'manual', signal: AbortSignal.timeout(2000) });
      const t = r.status === 200 ? await r.text() : '';
      if (path.endsWith('.json') ? /^\s*\{/.test(t) : /<html/i.test(t)) return t;
      console.log('client page: GitHub token read failed ' + r.status); // never the token or the page
    } catch { /* fall through to the public address */ }
  }
  try {
    const r = await fetch(RAW + path + (fresh ? '?v=' + Date.now() : ''), Object.assign({ signal: AbortSignal.timeout(3000) }, fresh ? {} : { cf: { cacheTtl: 60, cacheEverything: true } }));
    return r.status === 200 ? await r.text() : null;
  } catch { return null; }
}
async function repoReg(env, src, fresh) {
  const t = await rawGet(env, src.replace(/\.html$/, '.register.json'), fresh);
  let reg = null; try { reg = t ? JSON.parse(t) : null; } catch { reg = null; }
  return reg && reg.client && reg.items && typeof reg.items === 'object' && !Array.isArray(reg.items) ? reg : null;
}
async function loadPage(env, token, fresh) {
  const kv = JSON.parse((await env.KV.get('page:' + token)) || 'null');
  const src = await getSrc(env, token);
  if (!src) return kv;
  const reg = await repoReg(env, src, fresh);
  if (!reg || (kv && reg.client && kv.client && reg.client !== kv.client)) return kv;
  const base = kv || { client: reg.client, client_name: reg.client_name, week: reg.week, items: {} };
  return { ...base, items: { ...(base.items || {}), ...reg.items } };
}
async function loadHtml(env, token) {
  const src = await getSrc(env, token);
  if (src) {
    // Serve the repo page only when its register also loads, so every card shown can be saved.
    const [h, reg] = await Promise.all([rawGet(env, src), repoReg(env, src)]);
    const kv = JSON.parse((await env.KV.get('page:' + token)) || 'null');
    const same = !kv || !kv.client || reg && reg.client === kv.client;
    if (h && reg && same && h.length > 1000 && /<html/i.test(h)) return h;
  }
  return await env.KV.get('html:' + token);
}

export default {
  async fetch(req, env, ctx) {
    const u = new URL(req.url);
    const p = u.pathname.replace(/\/+$/, '');
    try {
      if (p === '/api/client-answer' && req.method === 'POST') return await answer(req, env, ctx);
      if (p === '/api/client-answer/state' && req.method === 'GET') return await state(u, env);
      if (p === '/api/client-answer/ping') return json({ ok: true, at: new Date().toISOString() });
      const m = p.match(/^\/c\/([a-f0-9]{32,64})$/);
      if (m && req.method === 'GET') {
        if (!u.pathname.endsWith('/')) return Response.redirect(`https://getbookedoutsolutions.com/c/${m[1]}/`, 301);
        const html = await loadHtml(env, m[1]);
        return new Response(html || GONE, { status: html ? 200 : 404, headers: {
          'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
          'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer', 'x-frame-options': 'SAMEORIGIN' } });
      }
      return new Response('Booked Out answers', { status: 200 });
    } catch (e) {
      return json({ saved: false, error: 'server' }, 500);
    }
  },
};

// B13 (Rickey approved Dec 13): the day-30 "Is this priced right?" card. Strict: only these three answers
// (no approved/change/done/help), optional short note. Feeds "price by wave" planning via agg:/ans:/log: like any card.
const PRICE = ['Too high', 'Fair', 'Too low'];
const PRICE_NOTE_MAX = 300;
const isPriceItem = (item, def) => item === 'price30' || (def && def.kind === 'price');

async function answer(req, env, ctx) {
  const raw = await req.text();
  if (raw.length > 20000) return json({ saved: false, error: 'too big' }, 413);
  let b; try { b = JSON.parse(raw); } catch { return json({ saved: false, error: 'bad json' }, 400); }
  const token = String(b.token || '');
  if (!TOKEN.test(token)) return json({ saved: false, error: 'bad page' }, 400);
  let page = await loadPage(env, token);
  if (!page) return json({ saved: false, error: 'unknown page' }, 404);
  // A card just merged can be newer than the cached register: re-read it fresh once before refusing.
  const want = [].concat(Array.isArray(b.answers) ? b.answers.map((a) => String(a && a.item || '')) : [], b.question && b.question.item && b.question.item !== '_general' ? [String(b.question.item)] : []);
  if (want.some((i) => !(page.items && page.items[i])) && (await getSrc(env, token))) page = (await loadPage(env, token, true)) || page;
  const now = new Date().toISOString();
  if (b.test === true) {
    await env.KV.put('test:' + token, JSON.stringify({ time: now, note: String(b.note || '').slice(0, 200) }), { expirationTtl: 60 * 60 * 24 * 30 });
    return json({ saved: true, test: true, time: now });
  }
  if (b.question) return await question(env, page, token, b.question, now);
  const list = Array.isArray(b.answers) ? b.answers.slice(0, 25) : [];
  if (!list.length) return json({ saved: false, error: 'no answers' }, 400);
  const rows = [];
  for (const a of list) {
    const item = String(a.item || '');
    const def = page.items && page.items[item];
    if (!ITEM.test(item) || !def) return json({ saved: false, error: 'unknown item ' + item.slice(0, 40) }, 400);
    const ans = String(a.answer || '').slice(0, 60);
    if (isPriceItem(item, def)) {
      if (typeof a.answer !== 'string' || !PRICE.includes(a.answer)) return json({ saved: false, error: 'bad answer' }, 400);
      if (a.note != null && typeof a.note !== 'string') return json({ saved: false, error: 'bad note' }, 400);
      if ((a.note || '').length > PRICE_NOTE_MAX) return json({ saved: false, error: 'note too long' }, 400);
    } else if (!BASE.includes(ans) && !(def.choices || []).includes(ans)) return json({ saved: false, error: 'bad answer' }, 400);
    const note = String(a.note || '').slice(0, 2000);
    if (ans === 'change' && !note.trim()) return json({ saved: false, error: 'empty change note' }, 400);
    rows.push({ client: page.client, token, item, title: def.title || item, answer: ans, note, time: now });
  }
  for (const r of rows) {
    await env.KV.put(`ans:${token}:${r.item}`, JSON.stringify(r));
    await env.KV.put(`log:${now}:${token}:${r.item}`, JSON.stringify(r), { expirationTtl: 60 * 60 * 24 * 90 });
  }
  // agg:<token> holds every answer for the page in one key (KV list() can lag up to a minute)
  const agg = JSON.parse((await env.KV.get('agg:' + token)) || '{}');
  for (const r of rows) agg[r.item] = { answer: r.answer, note: r.note, time: r.time };
  await env.KV.put('agg:' + token, JSON.stringify(agg));
  const answered = Object.keys(agg).filter((k) => page.items && page.items[k]).length;
  const total = Object.keys(page.items || {}).length;
  let finished = false;
  if (answered >= total && !(await env.KV.get('fin:' + token))) { finished = true; await env.KV.put('fin:' + token, now); }
  ctx.waitUntil(alert(env, page, token, rows, answered, total, finished));
  return json({ saved: true, time: now, answered, total, finished });
}

// Questions (Rickey Nov 15 12:20 pm): kept apart from answers, never count as answering a card.
async function question(env, page, token, q, now) {
  const item = String(q.item || '');
  if (item !== '_general' && !(ITEM.test(item) && page.items && page.items[item])) return json({ saved: false, error: 'unknown item' }, 400);
  const note = String(q.note || '').slice(0, 2000).trim();
  if (!note) return json({ saved: false, error: 'empty question' }, 400);
  const row = { id: now + '-' + Math.random().toString(36).slice(2, 7), client: page.client, token, item,
    title: item === '_general' ? 'General question' : (page.items[item].title || item), note, time: now };
  const all = JSON.parse((await env.KV.get('q:' + token)) || '[]');
  all.push(row);
  await env.KV.put('q:' + token, JSON.stringify(all.slice(-200)));
  await env.KV.put(`qlog:${now}:${token}`, JSON.stringify(row), { expirationTtl: 60 * 60 * 24 * 90 });
  return json({ saved: true, question: true, time: now, id: row.id });
}

async function state(u, env) {
  const token = u.searchParams.get('t') || '';
  if (!TOKEN.test(token)) return json({ error: 'bad page' }, 400);
  if (!(await env.KV.get('page:' + token)) && !(await getSrc(env, token))) return json({ error: 'unknown page' }, 404);
  const out = JSON.parse((await env.KV.get('agg:' + token)) || '{}');
  const keys = (await env.KV.list({ prefix: `ans:${token}:` })).keys;
  for (const k of keys) {
    const r = JSON.parse((await env.KV.get(k.name)) || 'null');
    if (r && (!out[r.item] || out[r.item].time < r.time)) out[r.item] = { answer: r.answer, note: r.note, time: r.time };
  }
  const qs = JSON.parse((await env.KV.get('q:' + token)) || '[]').map((r) => ({ id: r.id, item: r.item, note: r.note, time: r.time }));
  return json({ answers: out, questions: qs, finished: Boolean(await env.KV.get('fin:' + token)) });
}

async function alert(env, page, token, rows, answered, total, finished) {
  if (!env.ALERT_TO) return;
  const lines = rows.map((r) => `${r.title}: ${r.answer}${r.note ? ' - ' + r.note : ''}`);
  const body = {
    _subject: `Client answer - ${page.client_name || page.client}${finished ? ' - PAGE FINISHED' : ''} (${answered} of ${total})`,
    _template: 'table',
    _captcha: 'false',
    client: page.client,
    page_week: page.week || '',
    answers: lines.join('\n'),
    progress: `${answered} of ${total}${finished ? ' - finished' : ''}`,
    page: `https://getbookedoutsolutions.com/c/${token}/`,
  };
  let res = '';
  try {
    const r = await fetch('https://formsubmit.co/ajax/' + env.ALERT_TO, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json',
        origin: 'https://getbookedoutsolutions.com', referer: `https://getbookedoutsolutions.com/c/${token}/` },
      body: JSON.stringify(body),
    });
    res = r.status + ' ' + (await r.text()).slice(0, 300);
  } catch (e) { res = 'error ' + String(e && e.message || e); }
  await env.KV.put('alert:last', JSON.stringify({ at: new Date().toISOString(), res }));
}

const GONE = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Page not found | Booked Out Solutions</title><style>body{margin:0;font:18px/1.6 -apple-system,Segoe UI,Roboto,sans-serif;background:#EFE8DF;color:#2E2629}main{max-width:34rem;margin:0 auto;padding:3rem 1.2rem}h1{font-weight:500}</style></head><body><main><h1>This page isn\'t here</h1><p>This link may be from an older week. Please use the newest link in your email from Booked Out Solutions, or just reply to that email and we\'ll send it again.</p><p>Booked Out Solutions</p></main></body></html>';

function json(o, s = 200) {
  return new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
}
