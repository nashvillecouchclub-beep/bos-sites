// Booked Out Solutions - the Booked Out client app worker "bookedout-clientapp" (Dec 2 2026 build).
// One installable web app on getbookedoutsolutions.com, one private link per client, no sign-in.
// The Pages front door (sites/getbookedoutsolutions.com/_worker.js) passes /app/* and /api/app* here,
// so clients only ever see our domain. The app's JS, CSS and icons are static files on Pages
// (sites/getbookedoutsolutions.com/assets/clientapp/).
//
// Client routes (token = 32 to 64 lowercase hex):
//   GET  /app/<token>/                     the app (HTML shell; business name HTML-escaped)
//   GET  /app/<token>/manifest.webmanifest that client's own manifest (name "Booked Out", start_url and scope = that link)
//   GET  /app/<token>/data.json            the client's view (cleaned: no card digits, no therapy-client identities, staff see no billing)
//   GET  /app/<token>/install              "put it on your phone" page (Android install button, iPhone steps, open-in-Safari help)
//   GET  /app/sw.js                        service worker (scope /app/): keeps the last info for a weak signal
//   GET  /app/lost/                        "Email me my link" page
//   POST /api/app/action                   {token, kind, data}  -> saved as pending, 10 s to undo, then emailed by the cron
//   POST /api/app/undo                     {token, id}          -> cancels an action inside its 10 s window
//   POST /api/app/lost-link                {email}              -> same answer either way; link emailed by the cron (LIVE only)
//   GET  /api/app/ping                     {ok, live}
// Desk routes (all need k = STATUS_KEY, in the JSON body or the query string):
//   POST /api/app/desk/record   {k, record}                         upsert a client's data (tokens are made here, never taken)
//   POST /api/app/desk/reply    {k, id, action, text, status?}      reply to an action (adds to Correspondence, sets status)
//   POST /api/app/desk/reset    {k, id}                             new private link; the old one stops working at once
//   GET  /api/app/desk/actions?k=&id=                               the activity log (one client, or every client)
//   GET  /api/app/desk/photo?k=&a=<action id>&n=<0-4>               one photo a client sent
//   GET  /api/app/desk/recap?k=&id=&month=YYYY-MM                   monthly recap text + Results link (sending is the desk's job, LIVE gated)
//   GET  /api/app/status?k=                                         daily backup check: waiting > 1 business day, low ratings, problems
// Cron (every minute): emails each action older than 10 s that was not undone to rickey@getbookedoutsolutions.com,
// subject "CLIENT - REPLY NOW: <business name> - <action kind>". Failed sends stay queued and go on the problems list.
// LIVE switch: unless env.LIVE is "on", nothing is sent at all; actions are marked would_send.
// Storage (KV binding KV):
//   client:<id>   the client record          tok:<token>  {cid, role: owner|staff}
//   acts:<id>     activity log (newest last)  queue        pending sends [{t:'act'|'lost', cid, aid?, at}]
//   photo:<aid>:<n>  {type, b64}              email:<addr> client id (for lost links)
//   problems      failed sends (last 100)     lostrate:<addr>:<day> lost-link count
// No secrets in this file. Therapy clients: never therapy-client names, notes, call details or health info.

const SITE = 'https://getbookedoutsolutions.com';
const TOKEN = /^[a-f0-9]{32,64}$/;
const CID = /^[a-z0-9][a-z0-9-]{0,60}$/;
const ITEM = /^[A-Za-z0-9][A-Za-z0-9_-]{0,60}$/;
const TZ = 'America/Chicago';
export const INTERNAL_TO = 'rickey@getbookedoutsolutions.com';
export const SUBJECT_PREFIX = 'CLIENT - REPLY NOW: ';
export const UNDO_MS = 10000;          // the client's Undo window
const UNDO_GRACE = 1500;              // network slop for a late Undo tap
const SEND_AFTER = UNDO_MS + 2500;    // the cron never sends before this, so a late Undo still wins
const PHOTO_MAX = 4 * 1024 * 1024;    // bytes per photo
const PHOTO_COUNT = 5;
const ASSET_V = '20261202a';

export const KINDS = ['message', 'priority', 'rating', 'approve_post', 'change_post', 'approve_reply', 'change_reply', 'special',
  'business_update', 'photos', 'vacation', 'todo_done', 'addon_interest', 'referral', 'staff_link_add', 'staff_link_off',
  'lead_won', 'lead_lost', 'pause_request', 'cancel_request'];
const OWNER_ONLY = new Set(['staff_link_add', 'staff_link_off', 'pause_request', 'cancel_request']);
const TRADE_ONLY = new Set(['lead_won', 'lead_lost']);
const LABEL = { message: 'message', priority: 'priority', rating: 'rating', approve_post: 'post approved', change_post: 'post change',
  approve_reply: 'review reply approved', change_reply: 'review reply change', special: 'special', business_update: 'business info update',
  photos: 'photos', vacation: 'vacation mode', todo_done: 'to-do done', addon_interest: 'add-on interest', referral: 'referral',
  staff_link_add: 'office manager link added', staff_link_off: 'office manager link off', lead_won: 'lead won', lead_lost: 'lead lost',
  pause_request: 'pause request', cancel_request: 'cancel request' };

export default {
  async fetch(req, env, ctx) {
    const u = new URL(req.url);
    const p = u.pathname;
    try {
      if (p === '/api/app/ping') return json({ ok: true, live: isLive(env) });
      if (p === '/api/app/action' && req.method === 'POST') return await action(req, env);
      if (p === '/api/app/undo' && req.method === 'POST') return await undo(req, env);
      if (p === '/api/app/lost-link' && req.method === 'POST') return await lostLink(req, env);
      if (p === '/api/app/status' && req.method === 'GET') return await status(u, env);
      if (p.startsWith('/api/app/desk/')) return await desk(req, u, env);
      if (p === '/app/sw.js') return new Response(SW, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', 'service-worker-allowed': '/app/' } });
      if (p === '/app/lost' || p === '/app/lost/') return html(lostPage());
      const m = p.match(/^\/app\/([^/]+)(\/.*)?$/);
      if (m && req.method === 'GET') {
        const token = m[1], rest = m[2] || '';
        if (!TOKEN.test(token)) return html(gonePage(), 404);
        const t = await getTok(env, token);
        if (!t) return html(gonePage(), 404);
        if (rest === '') return Response.redirect(`${u.origin}/app/${token}/`, 301);
        const rec = await getRec(env, t.cid);
        if (!rec) return html(gonePage(), 404);
        if (rest === '/') return html(shell(rec, token, t.role));
        if (rest === '/manifest.webmanifest') return new Response(JSON.stringify(manifest(token)), { headers: { 'content-type': 'application/manifest+json', 'cache-control': 'no-cache', 'x-robots-tag': 'noindex' } });
        if (rest === '/data.json') return json(view(rec, t.role, await getActs(env, t.cid), token));
        if (rest === '/install' || rest === '/install/') return html(installPage(rec, token));
        return html(gonePage(), 404);
      }
      return new Response('Booked Out app', { status: 200, headers: { 'x-robots-tag': 'noindex' } });
    } catch (e) {
      return json({ ok: false, error: 'server' }, 500);
    }
  },
  async scheduled(event, env, ctx) { ctx.waitUntil(tick(env, Date.now())); },
};

// ---------------------------------------------------------------- storage helpers
const getJ = async (env, k, d = null) => { const v = await env.KV.get(k); if (v == null) return d; try { return JSON.parse(v); } catch { return d; } };
const putJ = (env, k, v, o) => env.KV.put(k, JSON.stringify(v), o);
const getTok = (env, token) => getJ(env, 'tok:' + token);
const getRec = (env, cid) => getJ(env, 'client:' + cid);
const getActs = (env, cid) => getJ(env, 'acts:' + cid, []);
export function isLive(env) { return String((env && env.LIVE) || 'off').trim().toLowerCase() === 'on'; }
function rand(n) { const b = new Uint8Array(n); crypto.getRandomValues(b); return [...b].map((x) => x.toString(16).padStart(2, '0')).join(''); }
export const newToken = () => rand(20); // 40 hex
function safeEq(a, b) { a = String(a || ''); b = String(b || ''); if (!a || !b || a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; }
const str = (v, n = 2000) => String(v == null ? '' : v).replace(/\r\n/g, '\n').slice(0, n).trim();
export const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------------------------------------------------------- cleaning (B33, B21, B43)
const CARD_KEY = /(card|cvv|cvc|^pan$|last_?4|ccnum|cc_?number|expir|exp_?(month|year|date))/i;
const CARD_VAL = /\b(?:\d[ -]?){12,18}\d\b/g;
// Removes every card-like field and any long digit run that could be a card number. Keeps the Square link.
export function stripCards(v) {
  if (Array.isArray(v)) return v.map(stripCards);
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) { if (CARD_KEY.test(k)) continue; o[k] = stripCards(x); }
    return o;
  }
  if (typeof v === 'string') return v.replace(CARD_VAL, (m) => (/^https?:/.test(v) ? m : '[removed]'));
  return v;
}
// Therapy clients: a lead keeps only its id, date and status. Never a name, contact, note or call detail.
export function stripTherapy(rec) {
  if (!rec || rec.kind !== 'therapy') return rec;
  const r = { ...rec };
  if (Array.isArray(r.leads)) r.leads = r.leads.map((l) => ({ id: str(l && l.id, 60), date: str(l && l.date, 30), status: ['won', 'lost'].includes(l && l.status) ? l.status : 'new' }));
  return r;
}

// The client's view (data.json). Only what the record holds; nothing made up.
export function view(rec, role, acts, token) {
  const { tokens, email, ...pub } = rec;
  const r = stripCards(stripTherapy(pub));
  const therapy = r.kind === 'therapy';
  const out = {
    name: r.business_name || '', kind: r.kind || 'trade', role, updated: r.updated || '', now: new Date().toISOString(),
    link: `${SITE}/app/${token}/`, contact: INTERNAL_TO,
    wins: r.wins || null, since: r.since || null, visits: r.visits || null, feed: arr(r.feed), reports: arr(r.reports),
    coming: arr(r.coming), approvals: { posts: arr(r.approvals && r.approvals.posts), replies: arr(r.approvals && r.approvals.replies), specials: arr(r.approvals && r.approvals.specials) },
    special_options: arr(r.special_options),
    correspondence: arr(r.correspondence), priorities: arr(r.priorities), business: r.business || null, vacation: !!r.vacation,
    todo: arr(r.todo), paperwork: arr(r.paperwork), addons: arr(r.addons), help: arr(r.help),
  };
  if (therapy) {
    const leads = arr(r.leads);
    const d0 = new Date(), month = d0.toISOString().slice(0, 7);
    const lastMonth = new Date(Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth() - 1, 15)).toISOString().slice(0, 7);
    const inq = r.inquiries && typeof r.inquiries === 'object' ? r.inquiries : null;
    out.inquiries = inq && typeof inq.this_month === 'number' ? { this_month: inq.this_month, last_month: typeof inq.last_month === 'number' ? inq.last_month : undefined }
      : leads.length ? { this_month: leads.filter((l) => String(l.date).slice(0, 7) === month).length, last_month: leads.filter((l) => String(l.date).slice(0, 7) === lastMonth).length } : null;
    out.leads = [];
  } else {
    out.leads = arr(r.leads).map((l) => ({ id: l.id, date: l.date, name: l.name, phone: l.phone, email: l.email, note: l.note, status: l.status || 'new', amount: l.amount }));
  }
  if (role === 'owner') {
    out.billing = r.billing ? cleanBilling(r.billing) : null;
    const st = rec.tokens && rec.tokens.staff;
    out.staff = st ? { name: str(st.name, 120), on: true, link: `${SITE}/app/${st.token}/` } : null;
  }
  // Show recent pending actions so the screen matches what the client just did.
  out.recent = acts.slice(-30).filter((a) => !a.undone).map((a) => ({ id: a.id, kind: a.kind, at: a.at, item: a.data && a.data.item, reply: a.reply ? { status: a.reply.status, at: a.reply.at } : null }));
  return out;
}
function cleanBilling(b) {
  const keep = ['package', 'price', 'next_charge_date', 'next_amount', 'paid_ahead_months', 'free', 'free_until', 'square_link', 'past', 'status', 'note'];
  const o = {};
  for (const k of keep) if (b[k] !== undefined) o[k] = b[k];
  if (o.square_link && !/^https:\/\/(square\.link|checkout\.square\.site|squareup\.com|[a-z0-9-]+\.square\.site)\//.test(String(o.square_link))) delete o.square_link;
  o.past = arr(o.past).map((p) => ({ date: p.date, amount: p.amount, receipt_url: /^https:\/\//.test(String(p.receipt_url || '')) ? p.receipt_url : '' }));
  return stripCards(o);
}
const arr = (x) => (Array.isArray(x) ? x : []);

// ---------------------------------------------------------------- actions (B38)
async function readJson(req, max) {
  const raw = await req.text();
  if (raw.length > max) return { err: json({ ok: false, error: 'too big' }, 413) };
  try { return { b: JSON.parse(raw) }; } catch { return { err: json({ ok: false, error: 'bad json' }, 400) }; }
}

async function action(req, env, now = Date.now()) {
  const { b, err } = await readJson(req, 30 * 1024 * 1024);
  if (err) return err;
  const token = String(b.token || '');
  if (!TOKEN.test(token)) return json({ ok: false, error: 'bad link' }, 400);
  const t = await getTok(env, token);
  if (!t) return json({ ok: false, error: 'unknown link' }, 404);
  const rec = await getRec(env, t.cid);
  if (!rec) return json({ ok: false, error: 'unknown link' }, 404);
  const kind = String(b.kind || '');
  if (!KINDS.includes(kind)) return json({ ok: false, error: 'unknown action' }, 400);
  if (OWNER_ONLY.has(kind) && t.role !== 'owner') return json({ ok: false, error: 'owner only' }, 403);
  if (TRADE_ONLY.has(kind) && rec.kind === 'therapy') return json({ ok: false, error: 'not for this account' }, 403);
  const v = validate(kind, b.data || {}, rec);
  if (v.error) return json({ ok: false, error: v.error }, 400);
  const at = new Date(now).toISOString();
  const a = { id: 'a' + now.toString(36) + rand(4), cid: rec.id, kind, data: v.data, at, by: t.role, status: 'pending' };
  if (kind === 'rating' && v.data.stars && v.data.stars <= 3) a.flag = true;
  if (kind === 'photos') {
    a.data.count = v.photos.length;
    for (let i = 0; i < v.photos.length; i++) await putJ(env, `photo:${a.id}:${i}`, v.photos[i], { expirationTtl: 60 * 60 * 24 * 180 });
  }
  const res = { ok: true, id: a.id, undo_ms: UNDO_MS, undo_until: new Date(now + UNDO_MS).toISOString() };
  a.undo = await apply(env, rec, a, res);
  rec.updated = at;
  await putJ(env, 'client:' + rec.id, rec);
  const acts = await getActs(env, rec.id);
  acts.push(a);
  await putJ(env, 'acts:' + rec.id, acts.slice(-1000));
  const q = await getJ(env, 'queue', []);
  q.push({ t: 'act', cid: rec.id, aid: a.id, at: now });
  await putJ(env, 'queue', q);
  if (a.flag) res.flag = true;
  return json(res);
}

function need(x, msg) { return x ? '' : msg; }
function findItem(list, id) { return arr(list).find((x) => x && String(x.id) === String(id)); }
// Checks one action's data. Returns {data} (cleaned) or {error}.
export function validate(kind, d, rec) {
  const text = str(d.text, 4000), item = String(d.item || '');
  const okItem = ITEM.test(item);
  const ap = rec.approvals || {};
  let e = '';
  switch (kind) {
    case 'message': case 'priority':
      e = need(text, 'please type something'); return e ? { error: e } : { data: { text } };
    case 'rating': {
      const stars = d.stars == null || d.stars === '' ? null : Number(d.stars);
      if (stars != null && !(Number.isInteger(stars) && stars >= 1 && stars <= 5)) return { error: 'stars 1 to 5' };
      if (stars == null && !text) return { error: 'please tap a star or type a note' };
      return { data: { stars, text } };
    }
    case 'approve_post': case 'change_post': case 'approve_reply': case 'change_reply': {
      const list = kind.endsWith('post') ? ap.posts : ap.replies;
      if (!okItem || !findItem(list, item)) return { error: 'unknown item' };
      if (kind.startsWith('change') && !text) return { error: 'please say what to change' };
      return { data: { item, text } };
    }
    case 'special': {
      if (d.item) { // approve or change a special we built
        if (!okItem || !findItem(ap.specials, item)) return { error: 'unknown item' };
        const decision = d.decision === 'change' ? 'change' : 'approve';
        if (decision === 'change' && !text) return { error: 'please say what to change' };
        return { data: { item, decision, text } };
      }
      const what = str(d.what, 500), when = str(d.when, 200);
      if (!what || !when) return { error: 'please pick what and when' };
      return { data: { what, when, text } };
    }
    case 'business_update': {
      const o = {};
      for (const f of ['hours', 'services', 'holidays', 'area']) if (d[f] != null && str(d[f], 2000)) o[f] = str(d[f], 2000);
      if (!Object.keys(o).length) return { error: 'nothing to update' };
      return { data: o };
    }
    case 'photos': {
      const ps = arr(d.photos);
      if (!ps.length) return { error: 'no photos' };
      if (ps.length > PHOTO_COUNT) return { error: 'up to 5 photos at a time' };
      const photos = [];
      for (const p of ps) {
        const m = String(p || '').match(/^data:(image\/(?:jpeg|png|webp|gif|heic|heif));base64,([A-Za-z0-9+/=]+)$/);
        if (!m) return { error: 'photos only' };
        const bytes = Math.floor(m[2].length * 3 / 4) - (m[2].endsWith('==') ? 2 : m[2].endsWith('=') ? 1 : 0);
        if (bytes > PHOTO_MAX) return { error: 'each photo must be under 4 MB' };
        photos.push({ type: m[1], b64: m[2] });
      }
      return { data: { text: str(d.text, 1000) }, photos };
    }
    case 'vacation': return { data: { on: !!d.on, text } };
    case 'todo_done': case 'addon_interest': {
      const list = kind === 'todo_done' ? rec.todo : rec.addons;
      if (!okItem || !findItem(list, item)) return { error: 'unknown item' };
      return { data: { item } };
    }
    case 'referral': {
      const name = str(d.name, 120), email = str(d.email, 200), phone = str(d.phone, 40), business = str(d.business, 160);
      if (!name) return { error: 'please add their name' };
      if (!email && !phone) return { error: 'please add an email or phone' };
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'that email looks wrong' };
      return { data: { name, email, phone, business, text } };
    }
    case 'staff_link_add': {
      if (rec.tokens && rec.tokens.staff) return { error: 'you already have an office manager link; turn it off first' };
      const name = str(d.name, 120);
      return name ? { data: { name } } : { error: 'please add their name' };
    }
    case 'staff_link_off':
      if (!(rec.tokens && rec.tokens.staff)) return { error: 'no office manager link is on' };
      return { data: {} };
    case 'lead_won': case 'lead_lost': {
      if (!okItem || !findItem(rec.leads, item)) return { error: 'unknown lead' };
      if (kind === 'lead_lost') return { data: { item, text } };
      const amount = d.amount === '' || d.amount == null ? null : Math.round(Number(String(d.amount).replace(/[$,\s]/g, '')) * 100) / 100;
      if (amount != null && !(isFinite(amount) && amount >= 0 && amount < 10000000)) return { error: 'please type the job amount in dollars' };
      return { data: { item, amount } };
    }
    case 'pause_request': case 'cancel_request': return { data: { text } };
  }
  return { error: 'unknown action' };
}

// Applies an action to the record now (so the screen matches), and returns how to put it back on Undo.
async function apply(env, rec, a, res) {
  const d = a.data, undo = [];
  const keep = (path) => undo.push({ path, value: JSON.parse(JSON.stringify(getPath(rec, path) ?? null)) });
  const ap = (rec.approvals = rec.approvals || {});
  switch (a.kind) {
    case 'message':
      keep('correspondence');
      rec.correspondence = [{ id: a.id, date: a.at, dir: 'in', subject: 'Message from the app', text: d.text }, ...arr(rec.correspondence)];
      break;
    case 'priority':
      keep('priorities');
      rec.priorities = [{ id: a.id, date: a.at, text: d.text, status: 'received' }, ...arr(rec.priorities)];
      break;
    case 'approve_post': case 'change_post': case 'approve_reply': case 'change_reply': {
      const key = a.kind.endsWith('post') ? 'posts' : 'replies';
      keep('approvals.' + key);
      ap[key] = arr(ap[key]).map((x) => (String(x.id) === d.item ? { ...x, status: a.kind.startsWith('approve') ? 'approved' : 'change', change: d.text || undefined } : x));
      break;
    }
    case 'special':
      keep('approvals.specials');
      if (d.item) ap.specials = arr(ap.specials).map((x) => (String(x.id) === d.item ? { ...x, status: d.decision === 'approve' ? 'approved' : 'change', change: d.text || undefined } : x));
      else ap.specials = [...arr(ap.specials), { id: a.id, what: d.what, when: d.when, status: 'requested', date: a.at }];
      break;
    case 'business_update':
      keep('business');
      rec.business = { ...(rec.business || {}), pending: d, status: 'sent', sent_at: a.at };
      break;
    case 'vacation':
      keep('vacation');
      rec.vacation = d.on;
      break;
    case 'todo_done':
      keep('todo');
      rec.todo = arr(rec.todo).map((x) => (String(x.id) === d.item ? { ...x, done: true, done_at: a.at } : x));
      break;
    case 'addon_interest':
      keep('addons');
      rec.addons = arr(rec.addons).map((x) => (String(x.id) === d.item ? { ...x, interested: true } : x));
      break;
    case 'lead_won': case 'lead_lost':
      keep('leads');
      rec.leads = arr(rec.leads).map((x) => (String(x.id) === d.item ? { ...x, status: a.kind === 'lead_won' ? 'won' : 'lost', amount: a.kind === 'lead_won' ? d.amount : undefined } : x));
      break;
    case 'staff_link_add': {
      keep('tokens.staff');
      const st = newToken();
      rec.tokens = rec.tokens || {};
      rec.tokens.staff = { token: st, name: d.name, created: a.at };
      await putJ(env, 'tok:' + st, { cid: rec.id, role: 'staff' });
      undo.push({ tok: st });
      res.staff_link = `${SITE}/app/${st}/`;
      break;
    }
    case 'staff_link_off': {
      keep('tokens.staff');
      const st = rec.tokens.staff.token;
      await env.KV.delete('tok:' + st);
      undo.push({ retok: st });
      rec.tokens.staff = null;
      break;
    }
    case 'pause_request': case 'cancel_request':
      keep('billing_request');
      rec.billing_request = { kind: a.kind, date: a.at, status: 'received' };
      break;
    default: break; // rating, photos, referral: saved in the log only
  }
  return undo;
}
function getPath(o, path) { return path.split('.').reduce((x, k) => (x == null ? undefined : x[k]), o); }
function setPath(o, path, v) { const ks = path.split('.'); let x = o; for (const k of ks.slice(0, -1)) { if (x[k] == null || typeof x[k] !== 'object') x[k] = {}; x = x[k]; } x[ks.at(-1)] = v; }

async function undo(req, env, now = Date.now()) {
  const { b, err } = await readJson(req, 4000);
  if (err) return err;
  const token = String(b.token || ''), id = String(b.id || '');
  if (!TOKEN.test(token)) return json({ ok: false, error: 'bad link' }, 400);
  const t = await getTok(env, token);
  if (!t) return json({ ok: false, error: 'unknown link' }, 404);
  const acts = await getActs(env, t.cid);
  const a = acts.find((x) => x.id === id);
  if (!a) return json({ ok: false, error: 'unknown action' }, 404);
  if (a.undone) return json({ ok: true, undone: true });
  if (a.status !== 'pending' || now - Date.parse(a.at) > UNDO_MS + UNDO_GRACE) return json({ ok: false, error: 'too late to undo' }, 409);
  const rec = await getRec(env, t.cid);
  for (const u of a.undo || []) {
    if (u.path) setPath(rec, u.path, u.value);
    if (u.tok) await env.KV.delete('tok:' + u.tok);
    if (u.retok) await putJ(env, 'tok:' + u.retok, { cid: rec.id, role: 'staff' });
  }
  if (a.kind === 'photos') for (let i = 0; i < (a.data.count || 0); i++) await env.KV.delete(`photo:${a.id}:${i}`);
  await putJ(env, 'client:' + rec.id, rec);
  a.undone = true; a.status = 'undone'; a.undone_at = new Date(now).toISOString();
  await putJ(env, 'acts:' + t.cid, acts);
  const q = (await getJ(env, 'queue', [])).filter((x) => x.aid !== id);
  await putJ(env, 'queue', q);
  return json({ ok: true, undone: true });
}

// ---------------------------------------------------------------- internal email + cron (B38)
export function internalEmail(rec, a) {
  const kind = LABEL[a.kind] || a.kind;
  const subject = (SUBJECT_PREFIX + `${oneLine(rec.business_name || rec.id)} - ${kind}`).slice(0, 200);
  const d = a.data || {};
  const lines = [`${rec.business_name} (${rec.id}, ${rec.kind}) sent this from the Booked Out app.`, `What: ${kind}`, `When: ${fmtTime(a.at)}`, `From: ${a.by === 'staff' ? 'office manager link' : 'owner link'}`, ''];
  const detail = { ...d };
  if (d.item) {
    const src = { approve_post: 'approvals.posts', change_post: 'approvals.posts', approve_reply: 'approvals.replies', change_reply: 'approvals.replies', special: 'approvals.specials', todo_done: 'todo', addon_interest: 'addons', lead_won: 'leads', lead_lost: 'leads' }[a.kind];
    const it = src && findItem(getPath(rec, src), d.item);
    if (it) detail.about = it.title || it.text || it.reviewer || it.what || (rec.kind === 'therapy' ? '' : it.name) || d.item;
  }
  for (const [k, v] of Object.entries(detail)) if (v !== '' && v != null) lines.push(`${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`);
  if (a.kind === 'photos') lines.push('', `Photos are saved: GET ${SITE}/api/app/desk/photo?a=${a.id}&n=0 (to ${(d.count || 1) - 1}) with the desk key.`);
  if (a.flag) lines.push('', 'LOW RATING (3 stars or less): reply today.');
  if (a.kind === 'referral') lines.push('', 'Sales lead (kind referral). Thank the client within 1 business day.');
  lines.push('', `Reply in the desk: POST ${SITE}/api/app/desk/reply {"id":"${rec.id}","action":"${a.id}","text":"..."} (answer within 1 business day).`);
  return { from: 'Booked Out App <rickey@getbookedoutsolutions.com>', to: INTERNAL_TO, subject, text: lines.join('\n') };
}
const oneLine = (s) => String(s || '').replace(/[\r\n]+/g, ' ').trim();
function fmtTime(iso) { try { return new Date(iso).toLocaleString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); } catch { return iso; } }

function lostEmail(rec) {
  return { from: 'Rickey Hallor <rickey@getbookedoutsolutions.com>', to: rec.email, subject: 'Your Booked Out app link',
    text: [`Hi,`, '', `Here is your private link to the Booked Out app for ${oneLine(rec.business_name)}:`, `${SITE}/app/${rec.tokens.owner}/`, '',
      'Keep it private: anyone with the link can see your page.', '', 'Rickey Hallor', 'Booked Out Solutions'].join('\n') };
}

export async function tick(env, now = Date.now(), f) {
  const q = await getJ(env, 'queue', []);
  const keepQ = [], done = [];
  const live = isLive(env);
  const actsCache = {};
  const loadActs = async (cid) => (actsCache[cid] = actsCache[cid] || (await getActs(env, cid)));
  for (const it of q) {
    if (now - it.at < SEND_AFTER) { keepQ.push(it); continue; }
    const rec = await getRec(env, it.cid);
    if (!rec) continue;
    if (it.t === 'lost') {
      if (!live || rec.test || !rec.email || !rec.tokens) { done.push({ lost: rec.id, would_send: true }); continue; }
      const r = await sendMail(env, lostEmail(rec), f);
      if (!r.ok) { it.tries = (it.tries || 0) + 1; await problem(env, `lost link email for ${rec.id}: ${r.error}`); if (it.tries < 50) keepQ.push(it); }
      continue;
    }
    const acts = await loadActs(it.cid);
    const a = acts.find((x) => x.id === it.aid);
    if (!a || a.undone) continue;
    const m = internalEmail(rec, a);
    if (!live) { a.status = 'saved'; a.mail = { state: 'would_send', at: new Date(now).toISOString(), to: m.to, subject: m.subject }; done.push(a.id); continue; }
    const r = await sendMail(env, m, f);
    if (r.ok) { a.status = 'saved'; a.mail = { state: 'sent', at: new Date(now).toISOString(), to: m.to, subject: m.subject, id: r.id || '' }; done.push(a.id); }
    else { a.mail = { state: 'failed', tries: (a.mail && a.mail.tries || 0) + 1, error: r.error, to: m.to, subject: m.subject }; keepQ.push(it); await problem(env, `${rec.id} ${a.id} ${a.kind}: ${r.error}`); }
  }
  for (const [cid, acts] of Object.entries(actsCache)) await putJ(env, 'acts:' + cid, acts);
  // Keep anything queued while this tick ran.
  const latest = await getJ(env, 'queue', []);
  const seen = new Set(q.map((x) => x.aid || ('lost:' + x.cid + x.at)));
  for (const x of latest) if (!seen.has(x.aid || ('lost:' + x.cid + x.at))) keepQ.push(x);
  await putJ(env, 'queue', keepQ);
  return { done, queued: keepQ.length };
}
async function problem(env, text) {
  const p = await getJ(env, 'problems', []);
  p.push({ at: new Date().toISOString(), text: String(text).slice(0, 300) });
  await putJ(env, 'problems', p.slice(-100));
}

const GMAIL_TOKEN = 'https://oauth2.googleapis.com/token';
const GMAIL_SEND = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const b64u = (s) => b64(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64 = (s) => { const by = new TextEncoder().encode(s); let bin = ''; for (const x of by) bin += String.fromCharCode(x); return btoa(bin); };
export function mime(m) {
  const hdr = (v) => ((v = String(v).replace(/[\r\n]+/g, ' ')) && /^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${b64(v)}?=`);
  return [`From: ${m.from}`, `To: ${m.to}`, `Subject: ${hdr(m.subject)}`, 'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64(m.text)].join('\r\n');
}
// Gmail API on our own Workspace mailbox (same OAuth client as the free report worker, gmail.send scope). Never throws.
async function sendMail(env, m, f) {
  try {
    if (!isLive(env)) return { ok: false, error: 'LIVE is off' };
    if (!env.GMAIL_CLIENT_ID || !env.GMAIL_CLIENT_SECRET || !env.GMAIL_REFRESH_TOKEN) return { ok: false, error: 'gmail route not set up' };
    const go = f || fetch;
    const t = await go(GMAIL_TOKEN, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: env.GMAIL_CLIENT_ID, client_secret: env.GMAIL_CLIENT_SECRET, refresh_token: env.GMAIL_REFRESH_TOKEN, grant_type: 'refresh_token' }).toString() });
    if (!t.ok) return { ok: false, error: 'gmail token ' + t.status };
    const tok = (await t.json()).access_token;
    const r = await go(GMAIL_SEND, { method: 'POST', headers: { authorization: 'Bearer ' + tok, 'content-type': 'application/json' }, body: JSON.stringify({ raw: b64u(mime(m)) }) });
    if (!r.ok) return { ok: false, error: 'gmail send ' + r.status };
    const j = await r.json();
    return { ok: true, id: j.id || '' };
  } catch (e) { return { ok: false, error: String((e && e.message) || e).slice(0, 200) }; }
}

// ---------------------------------------------------------------- lost link (B13)
async function lostLink(req, env) {
  const { b, err } = await readJson(req, 2000);
  if (err) return err;
  const email = str(b.email, 200).toLowerCase();
  const same = json({ ok: true, message: "If that email is on file, we'll send your link in a few minutes. Not there? Email rickey@getbookedoutsolutions.com." });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ ok: false, error: 'please type your email' }, 400);
  const cid = await env.KV.get('email:' + email);
  if (!cid) return same;
  const day = new Date().toISOString().slice(0, 10);
  const n = Number((await env.KV.get(`lostrate:${email}:${day}`)) || 0);
  if (n >= 3) return same;
  await env.KV.put(`lostrate:${email}:${day}`, String(n + 1), { expirationTtl: 60 * 60 * 48 });
  const q = await getJ(env, 'queue', []);
  q.push({ t: 'lost', cid, at: Date.now() - SEND_AFTER });
  await putJ(env, 'queue', q);
  return same;
}

// ---------------------------------------------------------------- desk (B13, B42, B41)
function deskKey(env, k) { return env.STATUS_KEY && safeEq(k, env.STATUS_KEY); }

async function desk(req, u, env) {
  const p = u.pathname;
  let b = {};
  if (req.method === 'POST') { const r = await readJson(req, 2 * 1024 * 1024); if (r.err) return r.err; b = r.b || {}; }
  const k = b.k || u.searchParams.get('k');
  if (!deskKey(env, k)) return json({ ok: false, error: 'forbidden' }, 403);
  if (p === '/api/app/desk/record' && req.method === 'POST') return await putRecord(env, b.record);
  if (p === '/api/app/desk/reply' && req.method === 'POST') return await reply(env, b);
  if (p === '/api/app/desk/reset' && req.method === 'POST') return await reset(env, String(b.id || ''));
  if (p === '/api/app/desk/actions' && req.method === 'GET') {
    const id = u.searchParams.get('id');
    const ids = id ? [id] : await getJ(env, 'clients', []);
    const out = {};
    for (const c of ids) if (CID.test(c)) out[c] = (await getActs(env, c)).map(({ undo, ...a }) => a);
    return json({ ok: true, actions: out });
  }
  if (p === '/api/app/desk/photo' && req.method === 'GET') {
    const a = u.searchParams.get('a') || '', n = u.searchParams.get('n') || '0';
    if (!/^a[a-z0-9]{6,40}$/.test(a) || !/^[0-4]$/.test(n)) return json({ ok: false, error: 'bad photo' }, 400);
    const ph = await getJ(env, `photo:${a}:${n}`);
    if (!ph) return json({ ok: false, error: 'no photo' }, 404);
    const bin = Uint8Array.from(atob(ph.b64), (c) => c.charCodeAt(0));
    return new Response(bin, { headers: { 'content-type': ph.type, 'cache-control': 'no-store' } });
  }
  if (p === '/api/app/desk/recap' && req.method === 'GET') {
    const rec = await getRec(env, u.searchParams.get('id') || '');
    if (!rec) return json({ ok: false, error: 'unknown client' }, 404);
    return json({ ok: true, live: isLive(env), recap: recap(rec, u.searchParams.get('month') || '') });
  }
  if (p === '/api/app/desk/clients' && req.method === 'GET') return json({ ok: true, clients: await getJ(env, 'clients', []) });
  return json({ ok: false, error: 'not found' }, 404);
}

// Upsert a record. Tokens are never taken from the desk; the first save makes the owner link.
export async function putRecord(env, input) {
  if (!input || typeof input !== 'object') return json({ ok: false, error: 'no record' }, 400);
  const id = String(input.id || '');
  if (!CID.test(id)) return json({ ok: false, error: 'bad id' }, 400);
  if (!['trade', 'therapy', 'own'].includes(input.kind)) return json({ ok: false, error: 'kind must be trade, therapy or own' }, 400);
  if (!str(input.business_name, 200)) return json({ ok: false, error: 'business_name needed' }, 400);
  const old = await getRec(env, id);
  const { tokens, ...rest } = input;
  let rec = stripTherapy(stripCards({ ...(old || {}), ...rest }));
  rec.tokens = (old && old.tokens) || {};
  if (!rec.tokens.owner) { rec.tokens.owner = newToken(); await putJ(env, 'tok:' + rec.tokens.owner, { cid: id, role: 'owner' }); }
  rec.updated = new Date().toISOString();
  if (old && old.email && old.email !== rec.email) await env.KV.delete('email:' + String(old.email).toLowerCase());
  if (rec.email) await env.KV.put('email:' + String(rec.email).toLowerCase(), id);
  await putJ(env, 'client:' + id, rec);
  const list = await getJ(env, 'clients', []);
  if (!list.includes(id)) { list.push(id); await putJ(env, 'clients', list); }
  return json({ ok: true, id, link: `${SITE}/app/${rec.tokens.owner}/`, install: `${SITE}/app/${rec.tokens.owner}/install` });
}

async function reply(env, b) {
  const id = String(b.id || ''), aid = String(b.action || '');
  const rec = await getRec(env, id);
  if (!rec) return json({ ok: false, error: 'unknown client' }, 404);
  const acts = await getActs(env, id);
  const a = acts.find((x) => x.id === aid);
  if (!a) return json({ ok: false, error: 'unknown action' }, 404);
  const text = str(b.text, 8000);
  const st = ['received', 'planned', 'done'].includes(b.status) ? b.status : 'done';
  const at = new Date().toISOString();
  a.reply = { at, text, status: st };
  if (text) rec.correspondence = [{ id: 'r' + Date.now().toString(36), date: at, dir: 'out', subject: b.subject ? str(b.subject, 200) : 'Re: ' + (LABEL[a.kind] || a.kind), text }, ...arr(rec.correspondence)];
  if (a.kind === 'priority') rec.priorities = arr(rec.priorities).map((x) => (x.id === a.id ? { ...x, status: st } : x));
  if (a.kind === 'business_update' && st === 'done' && rec.business) {
    rec.business = { ...rec.business, ...(rec.business.pending || {}), status: 'done', done_at: at };
    delete rec.business.pending;
  }
  if (a.kind === 'special' && !a.data.item) rec.approvals.specials = arr(rec.approvals.specials).map((x) => (x.id === a.id ? { ...x, status: st === 'done' ? 'building' : 'requested' } : x));
  if ((a.kind === 'pause_request' || a.kind === 'cancel_request') && rec.billing_request) rec.billing_request.status = st;
  rec.updated = at;
  await putJ(env, 'client:' + id, rec);
  await putJ(env, 'acts:' + id, acts);
  return json({ ok: true });
}

export async function reset(env, id) {
  const rec = await getRec(env, id);
  if (!rec) return json({ ok: false, error: 'unknown client' }, 404);
  const old = rec.tokens && rec.tokens.owner;
  if (old) await env.KV.delete('tok:' + old);
  const nt = newToken();
  rec.tokens = { ...(rec.tokens || {}), owner: nt };
  await putJ(env, 'tok:' + nt, { cid: id, role: 'owner' });
  await putJ(env, 'client:' + id, rec);
  return json({ ok: true, id, link: `${SITE}/app/${nt}/` });
}

// Monthly recap (B41): text and the Results deep link. Only numbers the record holds.
export function recap(rec, month) {
  const w = rec.wins || {};
  const m = month || w.month || new Date().toISOString().slice(0, 7);
  const label = new Date(m + '-15T12:00:00Z').toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const link = `${SITE}/app/${rec.tokens.owner}/#results/wins`;
  const rows = [];
  for (const [k, name] of [['reviews', 'new Google reviews'], ['leads', rec.kind === 'therapy' ? 'new inquiries' : 'new leads'], ['bookings', 'bookings']]) {
    if (typeof w[k] === 'number') rows.push(`${w[k]} ${name}` + (w.prev && typeof w.prev[k] === 'number' ? ` (last month ${w.prev[k]})` : ''));
  }
  const text = [`Hi,`, '', `Here is ${label} for ${oneLine(rec.business_name)}:`, ...(rows.length ? rows.map((r) => '- ' + r) : ['- Your numbers are on the way.']), '',
    `See all your results in one tap: ${link}`, '', 'Rickey Hallor', 'Booked Out Solutions'].join('\n');
  return { to: rec.email || '', subject: `Your ${label} results`, text, link, would_send: true };
}

// ---------------------------------------------------------------- status (B42)
// Due time = created + 24 business hours (Mon to Fri, Central time). Weekends do not count.
export function businessDue(iso) {
  let t = Date.parse(iso), left = 24;
  const H = 3600000;
  let guard = 0;
  while (left > 0 && guard++ < 500) {
    const wd = new Date(t).toLocaleString('en-US', { timeZone: TZ, weekday: 'short' });
    const next = t + H;
    if (wd !== 'Sat' && wd !== 'Sun') left--;
    t = next;
  }
  return t;
}
async function status(u, env, now = Date.now()) {
  if (!deskKey(env, u.searchParams.get('k'))) return json({ ok: false, error: 'forbidden' }, 403);
  const ids = await getJ(env, 'clients', []);
  const waiting = [], low = [];
  for (const id of ids) {
    const rec = await getRec(env, id);
    for (const a of await getActs(env, id)) {
      if (a.undone) continue;
      const row = { client: id, business_name: rec && rec.business_name, id: a.id, kind: a.kind, at: a.at, flag: !!a.flag, stars: a.data && a.data.stars, mail: a.mail ? a.mail.state : 'queued' };
      if (!a.reply && businessDue(a.at) < now) waiting.push({ ...row, due: new Date(businessDue(a.at)).toISOString() });
      if (a.flag) low.push({ ...row, replied: !!a.reply, flag: true });
    }
  }
  return json({ ok: true, live: isLive(env), now: new Date(now).toISOString(), waiting, low_ratings: low, problems: await getJ(env, 'problems', []), queue: (await getJ(env, 'queue', [])).length });
}

// ---------------------------------------------------------------- pages
export function manifest(token) {
  return {
    name: 'Booked Out', short_name: 'Booked Out', id: `/app/${token}/`, start_url: `/app/${token}/`, scope: `/app/${token}/`,
    display: 'standalone', orientation: 'any', background_color: '#16204A', theme_color: '#16204A',
    description: "Your Booked Out app: see everything we're doing for your business in one tap.",
    icons: [
      { src: '/assets/clientapp/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/assets/clientapp/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/assets/clientapp/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
function head(title, token) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">
<title>${esc(title)}</title>
<meta name="theme-color" content="#16204A">
<meta name="color-scheme" content="light dark">
${token ? `<link rel="manifest" href="/app/${token}/manifest.webmanifest">` : ''}
<meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Booked Out"><meta name="application-name" content="Booked Out">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<link rel="apple-touch-icon" href="/assets/clientapp/apple-touch-icon.png">
<link rel="icon" href="/assets/clientapp/logo.svg" type="image/svg+xml">
<link rel="preload" href="/fonts/instrument-sans.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/clientapp/app.css?v=${ASSET_V}">`;
}
const bootJson = (o) => JSON.stringify(o).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
export function shell(rec, token, role) {
  const name = rec.business_name || '';
  return `${head('Booked Out - ' + name, token)}
<script id="boot" type="application/json">${bootJson({ token, name, role, kind: rec.kind })}</script>
<script src="/assets/clientapp/app.js?v=${ASSET_V}" defer></script>
</head><body>
<div id="loading" class="loading" role="status"><img src="/assets/clientapp/logo.svg" alt="" width="96" height="96"><p class="brand">Booked Out</p><p class="biz">${esc(name)}</p><p class="muted">Loading your app...</p></div>
<div id="app" hidden></div>
<noscript><p style="padding:1rem">Please turn on JavaScript to use the Booked Out app, or email rickey@getbookedoutsolutions.com.</p></noscript>
</body></html>`;
}
export function installPage(rec, token) {
  return `${head('Put Booked Out on your phone', token)}
<script id="boot" type="application/json">${bootJson({ token, name: rec.business_name || '' })}</script>
<script src="/assets/clientapp/install.js?v=${ASSET_V}" defer></script>
</head><body class="page">
<header class="pagehead"><img src="/assets/clientapp/logo.svg" alt="Booked Out logo" width="48" height="48"><div><p class="brand">Booked Out</p><p class="biz">${esc(rec.business_name || '')}</p></div></header>
<main class="install" id="install">
<h1>Put Booked Out on your phone</h1>
<p class="lead">Your Booked Out app for your phone and computer: see everything we're doing for your business in one tap. No app store download needed.</p>
<div id="how"></div>
<p><a class="btn ghost" href="/app/${token}/">Open the app here instead</a></p>
</main>
<footer class="foot">Questions? <a href="mailto:rickey@getbookedoutsolutions.com">rickey@getbookedoutsolutions.com</a></footer>
</body></html>`;
}
function lostPage() {
  return `${head('Email me my link', '')}
<script src="/assets/clientapp/lost.js?v=${ASSET_V}" defer></script>
</head><body class="page">
<header class="pagehead"><img src="/assets/clientapp/logo.svg" alt="Booked Out logo" width="48" height="48"><div><p class="brand">Booked Out</p></div></header>
<main class="install">
<h1>Lost your app link?</h1>
<p class="lead">Type the email we have for your business. We'll email you your private link.</p>
<form id="lost"><label for="em">Your email</label><input id="em" name="email" type="email" autocomplete="email" required>
<button class="btn" type="submit">Email me my link</button></form>
<p id="msg" role="status" class="note"></p>
</main>
<footer class="foot">Questions? <a href="mailto:rickey@getbookedoutsolutions.com">rickey@getbookedoutsolutions.com</a></footer>
</body></html>`;
}
function gonePage() {
  return `${head("This link isn't working", '')}</head><body class="page">
<header class="pagehead"><img src="/assets/clientapp/logo.svg" alt="Booked Out logo" width="48" height="48"><div><p class="brand">Booked Out</p></div></header>
<main class="install"><h1>This link isn't working</h1><p class="lead">Links can change. Get your newest link by email.</p>
<p><a class="btn" href="/app/lost/">Email me my link</a></p></main>
<footer class="foot">Questions? <a href="mailto:rickey@getbookedoutsolutions.com">rickey@getbookedoutsolutions.com</a></footer>
</body></html>`;
}
function html(body, s = 200) {
  return new Response(body, { status: s, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache',
    'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff' } });
}
function json(o, s = 200) {
  return new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer' } });
}

// ---------------------------------------------------------------- service worker (B12, B40)
// App files: cache first (versioned). The app page and data.json: network first with a 4 s limit, then the last copy.
export const SW = `/* Booked Out app service worker */
const V='bo-app-${ASSET_V}';
const FILES=['/assets/clientapp/app.css?v=${ASSET_V}','/assets/clientapp/app.js?v=${ASSET_V}','/assets/clientapp/logo.svg','/assets/clientapp/icon-192.png','/fonts/instrument-sans.woff2','/assets/fonts/brico-800.woff2'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(V).then(c=>c.addAll(FILES)).catch(()=>{}));self.skipWaiting();});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k.startsWith('bo-app-')&&k!==V).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));});
function mark(r){if(!r)return r;const h=new Headers(r.headers);h.set('x-bo-offline','1');return new Response(r.body,{status:r.status,headers:h});}
function netFirst(req){return new Promise(res=>{let done=false;const fb=()=>caches.match(req).then(r=>{if(!done&&r){done=true;res(mark(r));}});
 const t=setTimeout(fb,4000);
 fetch(req).then(r=>{clearTimeout(t);if(r.ok){const c=r.clone();caches.open(V).then(x=>x.put(req,c));}if(!done){done=true;res(r);}})
 .catch(()=>{clearTimeout(t);caches.match(req).then(r=>{if(!done){done=true;res(mark(r)||new Response('{"offline":true}',{status:503,headers:{'content-type':'application/json'}}));}});});});}
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(e.request.method!=='GET'||u.origin!==location.origin)return;
 if(u.pathname.startsWith('/api/'))return;
 if(/^\\/app\\/[a-f0-9]{32,64}\\/(data\\.json)?$/.test(u.pathname)){e.respondWith(netFirst(new Request(u.origin+u.pathname)));return;}
 if(u.pathname.startsWith('/assets/clientapp/')||u.pathname.startsWith('/fonts/')||u.pathname.startsWith('/assets/fonts/')){e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request).then(n=>{const c=n.clone();if(n.ok)caches.open(V).then(x=>x.put(e.request,c));return n;})));}
});
// Phone notifications (B40): not switched on yet. TODO: add web push (VAPID keys as secrets, a subscribe endpoint,
// and showNotification here). Until then every alert goes by email.
self.addEventListener('push',e=>{});
`;
