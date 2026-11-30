// Booked Out Solutions - the Booked Out client app worker "bookedout-clientapp" (Dec 2 2026 build, checker rounds 1 and 2).
// One installable web app on getbookedoutsolutions.com, one private link per client, no sign-in.
// The Pages front door (sites/getbookedoutsolutions.com/_worker.js) passes /app/* and /api/app* here.
//
// HOW IT IS BUILT
// - Each client has ONE Durable Object (class ClientRoom, binding CLIENT_DO, named by client id). It holds everything that
//   changes for that client: the desk's content, the client's own state, the action log, the email queue and the alarm that
//   sends. A Durable Object runs one request at a time and every change here is made in memory first, then saved, with no
//   other await in between, so two taps at the same moment (owner + office manager, client + desk) can never undo each other.
// - KV (binding KV) is only for: link token -> client id (tok:), email -> client id (email:), the client id list (clients),
//   lost-link counters (lostrate:, lostip:) and the photos a client sends (photo:, too big for Durable Object values).
// - Desk-owned content and client-owned state are kept apart. A desk save never resets something the client already did
//   (approved, asked for a change, to-do done, add-on interest, lead won/lost, their messages and priorities, vacation)
//   unless the desk sets force:true on that item.
// - Sending: each action waits 10 s for Undo. The Durable Object alarm fires at the due time; the send step claims the action
//   ("sending") before it calls Gmail, and Undo marks "undone" before anything else, so an undone action never sends and
//   nothing sends twice. Failed sends retry after 1, 2, 5, 10, 30, 60, 60... minutes and stop after 10 tries (one problem entry).
// - LIVE switch: unless env.LIVE is "on", nothing is sent at all (marked would_send).
//
// Client routes (token = 32 to 64 lowercase hex):
//   GET  /app/<token>/  /app/<token>/manifest.webmanifest  /app/<token>/data.json  /app/<token>/install
//   GET  /app/sw.js  /app/lost/          POST /api/app/action {token, kind, data}   POST /api/app/undo {token, id}
//   POST /api/app/lost-link {email}      GET /api/app/ping
// Desk routes (header x-desk-key = STATUS_KEY; nothing else is accepted):
//   POST /api/app/desk/record {record}            POST /api/app/desk/reply {id, action, text, status?}
//   POST /api/app/desk/reset {id}                 GET  /api/app/desk/actions?id=     GET /api/app/desk/photo?a=&n=
//   GET  /api/app/desk/recap?id=&month=YYYY-MM    GET  /api/app/desk/clients         GET /api/app/status
// No secrets in this file. Therapy clients: never therapy-client names, notes, call details or health info.

const SITE = 'https://getbookedoutsolutions.com';
const LOGO = SITE + '/assets/clientapp/icon-192.png';
const TOKEN = /^[a-f0-9]{32,64}$/;
const CID = /^[a-z0-9][a-z0-9-]{0,60}$/;
const ITEM = /^[A-Za-z0-9][A-Za-z0-9_-]{0,60}$/;
const AID = /^a[a-z0-9]{6,40}$/;
const TZ = 'America/Chicago';
export const INTERNAL_TO = 'rickey@getbookedoutsolutions.com';
export const SUBJECT_PREFIX = 'CLIENT - REPLY NOW: ';
export const UNDO_MS = 10000;               // the client's Undo window
const UNDO_GRACE = 1500;                    // network slop for a late Undo tap
export const SEND_AFTER = UNDO_MS + 2500;   // the alarm never sends before this, so a late Undo still wins
export const BACKOFF_MIN = [1, 2, 5, 10, 30, 60];
export const MAX_TRIES = 10;
export const CLAIM_MS = 2 * 60 * 1000;      // a 'sending' claim older than this (restart mid-send) counts as a failed try
const PHOTO_MAX = 4 * 1024 * 1024;
const PHOTO_COUNT = 5;
const BODY_MAX = 6 * 1024 * 1024;
export const RATE_MAX = 30;                 // app actions per link per hour
export const LOST_IP_MAX = 10;              // lost-link requests per visitor IP per hour
export const LOST_PEER_MAX = 300;           // per direct caller IP per hour (front door traffic shares one address)
export const WEEK_CAP = 5;                  // new posts + specials shown per Mon-Sun week (review replies are never held)
const KEEP = 200;                           // client Emails / Priorities kept; older go to archive keys
const ASSET_V = '20261202c';

export const KINDS = ['message', 'priority', 'rating', 'approve_post', 'change_post', 'approve_reply', 'change_reply', 'special',
  'business_update', 'photos', 'vacation', 'todo_done', 'addon_interest', 'referral', 'staff_link_add', 'staff_link_off',
  'lead_won', 'lead_lost', 'pause_request', 'cancel_request'];
// Kinds that need an answer from us (the 1-business-day list). Plain approvals, to-do done etc. do not.
export const NEEDS_REPLY = new Set(['message', 'priority', 'rating', 'business_update', 'photos', 'special', 'referral', 'pause_request', 'cancel_request', 'change_post', 'change_reply', 'addon_interest', 'staff_link_add']);
const OWNER_ONLY = new Set(['staff_link_add', 'staff_link_off', 'pause_request', 'cancel_request']);
const TRADE_ONLY = new Set(['lead_won', 'lead_lost']);
const LABEL = { message: 'message', priority: 'priority', rating: 'rating', approve_post: 'post approved', change_post: 'post change',
  approve_reply: 'review reply approved', change_reply: 'review reply change', special: 'special', business_update: 'business info update',
  photos: 'photos', vacation: 'vacation mode', todo_done: 'to-do done', addon_interest: 'add-on interest', referral: 'referral',
  staff_link_add: 'office manager link added', staff_link_off: 'office manager link off', lead_won: 'lead won', lead_lost: 'lead lost',
  pause_request: 'pause request', cancel_request: 'cancel request' };

// ================================================================ the front worker
export default {
  async fetch(req, env, ctx) {
    const u = new URL(req.url);
    const p = u.pathname;
    try {
      if (p === '/api/app/ping') return json({ ok: true, live: isLive(env) });
      if (p === '/api/app/action' && req.method === 'POST') return await action(req, env);
      if (p === '/api/app/undo' && req.method === 'POST') return await undo(req, env);
      if (p === '/api/app/lost-link' && req.method === 'POST') return await lostLink(req, env);
      if (p === '/api/app/status' && req.method === 'GET') return await status(req, env);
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
        if (rest === '/manifest.webmanifest') return new Response(JSON.stringify(manifest(token)), { headers: { 'content-type': 'application/manifest+json', 'cache-control': 'no-cache', 'x-robots-tag': 'noindex' } });
        const r = await room(env, t.cid, '/view', { role: t.role, token });
        if (!r.ok) return html(gonePage(), 404);
        const v = await r.json();
        if (rest === '/') return html(shell(v, token, t.role));
        if (rest === '/data.json') return json(v);
        if (rest === '/install' || rest === '/install/') return html(installPage(v, token));
        return html(gonePage(), 404);
      }
      return new Response('Booked Out app', { status: 200, headers: { 'x-robots-tag': 'noindex' } });
    } catch (e) {
      return json({ ok: false, error: 'server' }, 500);
    }
  },
  // Backup only: the alarms do the sending. Every 5 minutes, ask each client's room to send anything overdue.
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => { for (const id of await getJ(env, 'clients', [])) if (CID.test(id)) await room(env, id, '/tick', {}).catch(() => {}); })());
  },
};

// ---------------------------------------------------------------- helpers
const getJ = async (env, k, d = null) => { const v = await env.KV.get(k); if (v == null) return d; try { return JSON.parse(v); } catch { return d; } };
const putJ = (env, k, v, o) => env.KV.put(k, JSON.stringify(v), o);
const getTok = (env, token) => getJ(env, 'tok:' + token);
export function isLive(env) { return String((env && env.LIVE) || 'off').trim().toLowerCase() === 'on'; }
function rand(n) { const b = new Uint8Array(n); crypto.getRandomValues(b); return [...b].map((x) => x.toString(16).padStart(2, '0')).join(''); }
export const newToken = () => rand(20);
function safeEq(a, b) { a = String(a || ''); b = String(b || ''); if (!a || !b || a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; }
const str = (v, n = 2000) => String(v == null ? '' : v).replace(/\r\n/g, '\n').slice(0, n).trim();
export const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const arr = (x) => (Array.isArray(x) ? x : []);
const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
async function room(env, cid, path, body) {
  const stub = env.CLIENT_DO.get(env.CLIENT_DO.idFromName(cid));
  return stub.fetch(new Request('https://room' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cid, ...body }) }));
}
async function readJson(req, max) {
  const cl = Number(req.headers.get('content-length') || 0);
  if (cl > max) return { err: json({ ok: false, error: 'too big' }, 413) };
  const raw = await req.text();
  if (raw.length > max) return { err: json({ ok: false, error: 'too big' }, 413) };
  try { return { b: JSON.parse(raw) }; } catch { return { err: json({ ok: false, error: 'bad json' }, 400) }; }
}
function chicagoParts(ms) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' });
  return Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
}
export function weekKey(ms) {
  const p = chicagoParts(ms);
  const back = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday);
  return new Date(Date.UTC(+p.year, +p.month - 1, +p.day) - back * 864e5).toISOString().slice(0, 10);
}
export function monthKey(ms) { const p = chicagoParts(ms); return `${p.year}-${p.month}`; }
const nextWeek = (wk) => new Date(Date.parse(wk + 'T12:00:00Z') + 7 * 864e5).toISOString().slice(0, 10);

// ---------------------------------------------------------------- cleaning (B33, B21, B43)
const CARD_KEYS = new Set(['card', 'cardnumber', 'pan', 'cvv', 'cvc', 'cardlast4', 'last4']);
const isCardKey = (k) => { const n = String(k).toLowerCase().replace(/[_-]/g, ''); return CARD_KEYS.has(n) || n.startsWith('exp'); };
export function luhn(digits) {
  let s = 0, alt = false;
  for (let i = digits.length - 1; i >= 0; i--) { let d = digits.charCodeAt(i) - 48; if (alt) { d *= 2; if (d > 9) d -= 9; } s += d; alt = !alt; }
  return s % 10 === 0;
}
const RUN = /(?<![\d])\d(?:[ -]?\d){12,18}(?![\d])/g;
export function stripCards(v) {
  if (Array.isArray(v)) return v.map(stripCards);
  if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) { if (isCardKey(k)) continue; o[k] = stripCards(x); } return o; }
  if (typeof v === 'string' && !/^https?:\/\//.test(v)) return v.replace(RUN, (m) => { const d = m.replace(/[ -]/g, ''); return d.length >= 13 && d.length <= 19 && luhn(d) ? '[removed]' : m; });
  return v;
}
export function stripTherapy(rec) {
  if (!rec || rec.kind !== 'therapy') return rec;
  const r = { ...rec };
  if (Array.isArray(r.leads)) r.leads = r.leads.map((l) => ({ id: str(l && l.id, 60), date: str(l && l.date, 30), status: ['won', 'lost'].includes(l && l.status) ? l.status : 'new' }));
  return r;
}
function cleanBilling(b) {
  const keep = ['package', 'price', 'next_charge_date', 'next_amount', 'paid_ahead_months', 'free', 'free_until', 'square_link', 'past', 'status'];
  const o = {};
  for (const k of keep) if (b[k] !== undefined) o[k] = b[k];
  if (o.square_link && !/^https:\/\/(square\.link|checkout\.square\.site|squareup\.com|[a-z0-9-]+\.square\.site)\//.test(String(o.square_link))) delete o.square_link;
  o.past = arr(o.past).map((p) => ({ date: p.date, amount: p.amount, receipt_url: /^https:\/\//.test(String(p.receipt_url || '')) ? p.receipt_url : '' }));
  return stripCards(o);
}

// ---------------------------------------------------------------- weekly cap (posts + specials; replies never held)
const CAPPED = ['posts', 'specials'];
const needsOk = (list, x) => (list === 'specials' ? x && x.status === 'ready' : x && (!x.status || x.status === 'new' || x.status === 'ready'));
// Gives each new post/special waiting for approval the week it may be shown: this week while there is room, then later weeks.
export function schedule(old, rec, now) {
  const sched = {}, per = {};
  const oldS = (old && old.sched) || {};
  for (const l of CAPPED) for (const x of arr(rec.approvals && rec.approvals[l])) { const k = l + ':' + x.id; if (oldS[k]) { sched[k] = oldS[k]; per[oldS[k]] = (per[oldS[k]] || 0) + 1; } }
  for (const l of CAPPED) for (const x of arr(rec.approvals && rec.approvals[l])) {
    const k = l + ':' + x.id;
    if (sched[k] || !needsOk(l, x)) continue;
    let wk = weekKey(now);
    while ((per[wk] || 0) >= WEEK_CAP) wk = nextWeek(wk);
    sched[k] = wk; per[wk] = (per[wk] || 0) + 1;
  }
  return sched;
}

// ---------------------------------------------------------------- checks for one action
function findItem(list, id) { return arr(list).find((x) => x && String(x.id) === String(id)); }
export function validate(kind, d, m) { // m = the merged view (what the client can see)
  const text = str(d.text, 4000), item = String(d.item || '');
  const okItem = ITEM.test(item);
  const ap = m.approvals || {};
  switch (kind) {
    case 'message': case 'priority': return text ? { data: { text } } : { error: 'please type something' };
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
      if (d.item) {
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
      return Object.keys(o).length ? { data: o } : { error: 'nothing to update' };
    }
    case 'photos': {
      const n = Number(d.count);
      if (!(n >= 1 && n <= PHOTO_COUNT)) return { error: 'no photos' };
      return { data: { text: str(d.text, 1000), count: n } };
    }
    case 'vacation': return { data: { on: !!d.on, text } };
    case 'todo_done': case 'addon_interest':
      return okItem && findItem(kind === 'todo_done' ? m.todo : m.addons, item) ? { data: { item } } : { error: 'unknown item' };
    case 'referral': {
      const name = str(d.name, 120), email = str(d.email, 200), phone = str(d.phone, 40), business = str(d.business, 160);
      if (!name) return { error: 'please add their name' };
      if (!email && !phone) return { error: 'please add an email or phone' };
      if (email && !EMAIL.test(email)) return { error: 'that email looks wrong' };
      return { data: { name, email, phone, business, text } };
    }
    case 'staff_link_add': {
      if (m.staff_on) return { error: 'you already have an office manager link; turn it off first' };
      const name = str(d.name, 120), email = str(d.email, 200).replace(/[\r\n]/g, '');
      if (!name) return { error: 'please add their name' };
      if (email && !EMAIL.test(email)) return { error: 'that email looks wrong' };
      return { data: { name, email } };
    }
    case 'staff_link_off': return m.staff_on ? { data: {} } : { error: 'no office manager link is on' };
    case 'lead_won': case 'lead_lost': {
      if (!okItem || !findItem(m.leads, item)) return { error: 'unknown lead' };
      if (kind === 'lead_lost') return { data: { item, text } };
      const amount = d.amount === '' || d.amount == null ? null : Math.round(Number(String(d.amount).replace(/[$,\s]/g, '')) * 100) / 100;
      if (amount != null && !(isFinite(amount) && amount >= 0 && amount < 10000000)) return { error: 'please type the job amount in dollars' };
      return { data: { item, amount } };
    }
    case 'pause_request': case 'cancel_request': return { data: { text } };
  }
  return { error: 'unknown action' };
}
export function validPhotos(ps) {
  ps = arr(ps);
  if (!ps.length) return { error: 'no photos' };
  if (ps.length > PHOTO_COUNT) return { error: 'up to 5 photos at a time' };
  const out = [];
  for (const p of ps) {
    const m = String(p || '').match(/^data:(image\/(?:jpeg|png|webp|gif|heic|heif));base64,([A-Za-z0-9+/=]+)$/);
    if (!m) return { error: 'photos only' };
    const bytes = Math.floor(m[2].length * 3 / 4) - (m[2].endsWith('==') ? 2 : m[2].endsWith('=') ? 1 : 0);
    if (bytes > PHOTO_MAX) return { error: 'each photo must be under 4 MB' };
    out.push({ type: m[1], b64: m[2] });
  }
  return { photos: out };
}

// ---------------------------------------------------------------- client routes (front worker)
async function action(req, env) {
  const now = Date.now();
  const { b, err } = await readJson(req, BODY_MAX);
  if (err) return err;
  const token = String(b.token || '');
  if (!TOKEN.test(token)) return json({ ok: false, error: 'bad link' }, 400);
  const t = await getTok(env, token);
  if (!t) return json({ ok: false, error: 'unknown link' }, 404);
  const kind = String(b.kind || '');
  const data = b.data && typeof b.data === 'object' ? { ...b.data } : {};
  let photos = null;
  if (kind === 'photos') { const v = validPhotos(data.photos); if (v.error) return json({ ok: false, error: v.error }, 400); photos = v.photos; data.count = photos.length; delete data.photos; }
  const rid = /^[a-z0-9-]{8,40}$/.test(String(b.rid || '')) ? String(b.rid) : '';
  const r = await room(env, t.cid, '/action', { role: t.role, token, kind, data, rid });
  const j = await r.json();
  if (!r.ok) return json(j, r.status);
  if (photos) for (let i = 0; i < photos.length; i++) await putJ(env, `photo:${j.id}:${i}`, photos[i], { expirationTtl: 60 * 60 * 24 * 180 });
  return json(j);
}
async function undo(req, env) {
  const { b, err } = await readJson(req, 4000);
  if (err) return err;
  const token = String(b.token || ''), id = String(b.id || '');
  if (!TOKEN.test(token)) return json({ ok: false, error: 'bad link' }, 400);
  if (!AID.test(id)) return json({ ok: false, error: 'unknown action' }, 404);
  const t = await getTok(env, token);
  if (!t) return json({ ok: false, error: 'unknown link' }, 404);
  const r = await room(env, t.cid, '/undo', { id });
  const j = await r.json();
  if (r.ok && j.photos) for (let i = 0; i < j.photos; i++) await env.KV.delete(`photo:${id}:${i}`);
  return json(j, r.status);
}
async function lostLink(req, env) {
  const { b, err } = await readJson(req, 2000);
  if (err) return err;
  const email = str(b.email, 200).toLowerCase();
  const same = json({ ok: true, message: "If that email is on file, we'll send your link in a few minutes. Not there? Email rickey@getbookedoutsolutions.com." });
  if (!EMAIL.test(email)) return json({ ok: false, error: 'please type your email' }, 400);
  // Per-IP limit. Through our site the Pages front door forwards the visitor's IP in x-bo-client-ip (it removes any copy
  // the visitor sent). Someone calling this worker directly could fake that header, so the caller's own CF-Connecting-IP
  // is also limited (higher cap, because every front-door request shares the front door's address).
  const hour = new Date(Date.now()).toISOString().slice(0, 13);
  const ip = (req.headers.get('x-bo-client-ip') || req.headers.get('cf-connecting-ip') || 'unknown').slice(0, 64);
  const peer = (req.headers.get('cf-connecting-ip') || 'unknown').slice(0, 64);
  const ipn = Number((await env.KV.get(`lostip:${ip}:${hour}`)) || 0);
  const peern = Number((await env.KV.get(`lostpeer:${peer}:${hour}`)) || 0);
  if (ipn >= LOST_IP_MAX || peern >= LOST_PEER_MAX) return same;
  await env.KV.put(`lostip:${ip}:${hour}`, String(ipn + 1), { expirationTtl: 60 * 60 * 2 });
  await env.KV.put(`lostpeer:${peer}:${hour}`, String(peern + 1), { expirationTtl: 60 * 60 * 2 });
  const cid = await env.KV.get('email:' + email);
  if (!cid) return same;
  const day = new Date(Date.now()).toISOString().slice(0, 10);
  const n = Number((await env.KV.get(`lostrate:${email}:${day}`)) || 0);
  if (n >= 3) return same;
  await env.KV.put(`lostrate:${email}:${day}`, String(n + 1), { expirationTtl: 60 * 60 * 48 });
  await room(env, cid, '/lost', {});
  return same;
}

// ---------------------------------------------------------------- desk (front worker): header x-desk-key only
function deskOk(env, req) { return !!env.STATUS_KEY && safeEq(req.headers.get('x-desk-key'), env.STATUS_KEY); }
async function desk(req, u, env) {
  if (!deskOk(env, req)) return json({ ok: false, error: 'forbidden' }, 403);
  const p = u.pathname;
  let b = {};
  if (req.method === 'POST') { const r = await readJson(req, 2 * 1024 * 1024); if (r.err) return r.err; b = r.b || {}; }
  const pass = async (cid, path, body) => { if (!CID.test(String(cid || ''))) return json({ ok: false, error: 'bad id' }, 400); const r = await room(env, cid, path, body); return json(await r.json(), r.status); };
  if (p === '/api/app/desk/record' && req.method === 'POST') {
    const rec = b.record;
    if (!rec || typeof rec !== 'object') return json({ ok: false, error: 'no record' }, 400);
    const id = String(rec.id || '');
    if (!CID.test(id)) return json({ ok: false, error: 'bad id' }, 400);
    const r = await room(env, id, '/put', { record: rec });
    const j = await r.json();
    if (!r.ok) return json(j, r.status);
    if (j.old_email && j.old_email !== j.email) await env.KV.delete('email:' + j.old_email);
    if (j.email) await env.KV.put('email:' + j.email, id);
    const list = await getJ(env, 'clients', []);
    if (!list.includes(id)) { list.push(id); await putJ(env, 'clients', list); }
    delete j.old_email;
    return json(j);
  }
  if (p === '/api/app/desk/reply' && req.method === 'POST') return pass(b.id, '/reply', b);
  if (p === '/api/app/desk/reset' && req.method === 'POST') return pass(b.id, '/reset', {});
  if (p === '/api/app/desk/actions' && req.method === 'GET') {
    const id = u.searchParams.get('id');
    const ids = id ? [id] : await getJ(env, 'clients', []);
    const out = {};
    for (const c of ids) if (CID.test(c)) { const r = await room(env, c, '/actions', {}); if (r.ok) out[c] = (await r.json()).actions; }
    return json({ ok: true, actions: out });
  }
  if (p === '/api/app/desk/photo' && req.method === 'GET') {
    const a = u.searchParams.get('a') || '', n = u.searchParams.get('n') || '0';
    if (!AID.test(a) || !/^[0-4]$/.test(n)) return json({ ok: false, error: 'bad photo' }, 400);
    const ph = await getJ(env, `photo:${a}:${n}`);
    if (!ph) return json({ ok: false, error: 'no photo' }, 404);
    const bin = Uint8Array.from(atob(ph.b64), (c) => c.charCodeAt(0));
    return new Response(bin, { headers: { 'content-type': ph.type, 'cache-control': 'no-store' } });
  }
  if (p === '/api/app/desk/recap' && req.method === 'GET') return pass(u.searchParams.get('id'), '/recap', { month: u.searchParams.get('month') || '' });
  if (p === '/api/app/desk/clients' && req.method === 'GET') return json({ ok: true, clients: await getJ(env, 'clients', []) });
  return json({ ok: false, error: 'not found' }, 404);
}
async function status(req, env) {
  if (!deskOk(env, req)) return json({ ok: false, error: 'forbidden' }, 403);
  const out = { ok: true, live: isLive(env), now: new Date(Date.now()).toISOString(), waiting: [], low_ratings: [], problems: [], queue: 0 };
  for (const id of await getJ(env, 'clients', [])) {
    if (!CID.test(id)) continue;
    const r = await room(env, id, '/status', {});
    if (!r.ok) continue;
    const s = await r.json();
    out.waiting.push(...s.waiting); out.low_ratings.push(...s.low_ratings); out.problems.push(...s.problems); out.queue += s.queue;
  }
  return json(out);
}

// ---------------------------------------------------------------- business days (B42)
export function businessDue(iso) {
  let t = Date.parse(iso), left = 24, guard = 0;
  while (left > 0 && guard++ < 500) {
    const wd = new Date(t).toLocaleString('en-US', { timeZone: TZ, weekday: 'short' });
    if (wd !== 'Sat' && wd !== 'Sun') left--;
    t += 3600000;
  }
  return t;
}

// ================================================================ the Durable Object: one per client
// Storage keys: rec (desk content), cs (client-owned state), tokens, act:<aid>, out:<id>, problems, arch:<field>:<time>.
// Uses the SQLite storage backend (values up to 2 MB). Every change: memory first, then put, no await in between.
export class ClientRoom {
  constructor(state, env) {
    this.state = state; this.storage = state.storage; this.env = env;
    this.rec = null; this.cs = null; this.tokens = {}; this.acts = new Map(); this.outs = new Map(); this.problems = []; this.rl = {}; this.rids = {};
    this.inflight = new Set(); // ids this instance is sending right now
    this.ready = state.blockConcurrencyWhile(async () => {
      this.rec = (await this.storage.get('rec')) || null;
      this.cs = (await this.storage.get('cs')) || emptyCs();
      this.tokens = (await this.storage.get('tokens')) || {};
      this.problems = (await this.storage.get('problems')) || [];
      this.rl = (await this.storage.get('rl')) || {};
      this.rids = (await this.storage.get('rids')) || {};
      for (const [k, v] of await this.storage.list({ prefix: 'act:' })) this.acts.set(k.slice(4), v);
      for (const [k, v] of await this.storage.list({ prefix: 'out:' })) this.outs.set(k.slice(4), v);
    });
  }
  async fetch(req) {
    await this.ready;
    const p = new URL(req.url).pathname;
    let b = {};
    try { b = await req.json(); } catch {}
    this.cid = this.cid || b.cid;
    try {
      switch (p) {
        case '/view': return this.rec ? json(this.view(b.role, b.token)) : json({ ok: false, error: 'unknown client' }, 404);
        case '/action': return await this.action(b);
        case '/undo': return await this.undo(b);
        case '/put': return await this.put(b.record);
        case '/reply': return await this.reply(b);
        case '/reset': return await this.reset();
        case '/actions': return json({ ok: true, actions: [...this.acts.values()].sort((a, c) => (a.id < c.id ? -1 : 1)).map(({ undo, ...a }) => a) });
        case '/status': return json(this.status());
        case '/recap': return this.rec ? json({ ok: true, live: isLive(this.env), recap: recap(this.merged(), this.tokens.owner, b.month) }) : json({ ok: false, error: 'unknown client' }, 404);
        case '/lost': return await this.lost();
        case '/tick': await this.process(); return json({ ok: true });
      }
      return json({ ok: false, error: 'not found' }, 404);
    } catch (e) { return json({ ok: false, error: 'server' }, 500); }
  }
  async alarm() { await this.ready; await this.process(); }

  // ---------- the merged record: desk content with the client's own state on top
  merged() {
    const rec = this.rec || {}, cs = this.cs, wk = weekKey(Date.now()), sched = rec.sched || {};
    const over = (list, x) => { const c = cs.items[list + ':' + x.id]; return c ? { ...x, ...c } : x; };
    const ap = {};
    for (const l of ['posts', 'replies', 'specials']) {
      ap[l] = arr(rec.approvals && rec.approvals[l]).filter((x) => l === 'replies' || !needsOk(l, x) || !sched[l + ':' + x.id] || sched[l + ':' + x.id] <= wk).map((x) => over(l, x));
    }
    ap.specials = [...ap.specials, ...cs.specials];
    const byDate = (a, b) => String(b.date).localeCompare(String(a.date));
    const mergeById = (a, b) => { const m = new Map(); for (const x of arr(a)) m.set(String(x.id), x); for (const x of arr(b)) m.set(String(x.id), { ...(m.get(String(x.id)) || {}), ...x }); return [...m.values()].sort(byDate); };
    const bz = rec.business || cs.business ? { ...(rec.business || {}), ...((cs.business && cs.business.values) || {}) } : null;
    if (bz && cs.business) { if (cs.business.pending) bz.pending = cs.business.pending; bz.status = cs.business.status; bz.sent_at = cs.business.sent_at; bz.done_at = cs.business.done_at; }
    return {
      ...rec, approvals: ap,
      todo: arr(rec.todo).map((x) => over('todo', x)), addons: arr(rec.addons).map((x) => over('addons', x)), leads: arr(rec.leads).map((x) => over('leads', x)),
      correspondence: mergeById(rec.correspondence, cs.mail), priorities: mergeById(rec.priorities, cs.priorities),
      business: bz, vacation: cs.vacation != null ? cs.vacation : !!rec.vacation, billing_request: cs.billing_request || null,
      updated: [rec.updated, cs.updated].filter(Boolean).sort().pop() || '', staff_on: !!this.tokens.staff,
    };
  }
  // The client's view (data.json). Pure: never writes.
  view(role, token) {
    const m = this.merged();
    const { tokens, email, sched, held_approvals, staff_on, ...pub } = m;
    const r = stripCards(stripTherapy(pub));
    const out = {
      name: r.business_name || '', kind: r.kind || 'trade', role, updated: r.updated, now: new Date(Date.now()).toISOString(),
      link: `${SITE}/app/${token}/`, contact: INTERNAL_TO,
      wins: r.wins || null, since: r.since || null, visits: r.visits || null, feed: arr(r.feed), reports: arr(r.reports), coming: arr(r.coming),
      approvals: r.approvals, special_options: arr(r.special_options), correspondence: arr(r.correspondence), priorities: arr(r.priorities),
      business: r.business, vacation: !!r.vacation, todo: arr(r.todo), paperwork: arr(r.paperwork), addons: arr(r.addons), help: arr(r.help),
    };
    if (r.kind === 'therapy') { out.inquiries = inquiries(m); out.leads = []; }
    else out.leads = arr(r.leads).map((l) => ({ id: l.id, date: l.date, name: l.name, phone: l.phone, email: l.email, note: l.note, status: l.status || 'new', amount: l.amount }));
    if (role === 'owner') {
      out.billing = r.billing ? cleanBilling(r.billing) : null;
      out.billing_request = m.billing_request ? { kind: m.billing_request.kind, date: m.billing_request.date, status: m.billing_request.status } : null;
      const st = this.tokens.staff;
      out.staff = st ? { name: str(st.name, 120), email: str(st.email, 200), on: true, link: `${SITE}/app/${st.token}/` } : null;
    }
    return out;
  }

  // ---------- desk save: desk content only; client state is kept unless the desk sets force:true on an item
  async put(input) {
    if (!['trade', 'therapy', 'own'].includes(input.kind)) return json({ ok: false, error: 'kind must be trade, therapy or own' }, 400);
    if (!str(input.business_name, 200)) return json({ ok: false, error: 'business_name needed' }, 400);
    const now = Date.now(), old = this.rec;
    const { tokens, sched, held_approvals, ...rest } = input;
    const rec = stripTherapy(stripCards({ ...(old || {}), ...rest }));
    const forced = [];
    const CONTENT = { posts: ['title', 'text', 'image_url', 'video_url'], replies: ['review', 'reply'], specials: ['title', 'what', 'text'], todo: ['text'], addons: ['title', 'text'], leads: ['name', 'phone', 'email'] };
    const lists = [['approvals.posts', 'posts'], ['approvals.replies', 'replies'], ['approvals.specials', 'specials'], ['todo', 'todo'], ['addons', 'addons'], ['leads', 'leads']];
    for (const [path, key] of lists) {
      const L = path.split('.').reduce((x, k) => x && x[k], rec);
      const oldL = old ? path.split('.').reduce((x, k) => x && x[k], stripTherapy(old)) : null;
      for (const x of arr(L)) {
        if (!x) continue;
        if (x.force === true) { forced.push(key + ':' + x.id); delete x.force; continue; }
        const was = findItem(oldL, x.id);
        if (was && CONTENT[key].some((f) => (was[f] ?? '') !== (x[f] ?? ''))) return json({ ok: false, error: 'id reused for different content', list: key, id: String(x.id), hint: 'use a new id, or send "force": true on this item to replace it and reset what the client did' }, 409);
      }
    }
    rec.sched = schedule(old, rec, now);
    rec.updated = new Date(now).toISOString();
    const cs = this.cs;
    for (const k of forced) delete cs.items[k];
    if (rest.business && cs.business && cs.business.status === 'done') cs.business = null; // desk now holds the applied values
    let made = false;
    const tokens0 = this.tokens;
    if (!tokens0.owner) { this.tokens = { ...tokens0, owner: newToken() }; made = true; }
    const oldEmail = old && old.email ? String(old.email).toLowerCase() : '';
    this.rec = rec;
    await this.storage.put({ rec, cs, tokens: this.tokens });
    if (made) await putJ(this.env, 'tok:' + this.tokens.owner, { cid: rec.id, role: 'owner' });
    const held = Object.values(rec.sched).filter((w) => w > weekKey(now)).length;
    return json({ ok: true, id: rec.id, link: `${SITE}/app/${this.tokens.owner}/`, install: `${SITE}/app/${this.tokens.owner}/install`, held, email: rec.email ? String(rec.email).toLowerCase() : '', old_email: oldEmail });
  }

  // ---------- one app action
  async action(b) {
    if (!this.rec) return json({ ok: false, error: 'unknown link' }, 404);
    const kind = String(b.kind || ''), role = b.role;
    // The same request sent twice (a resend after a lost answer) gives back the first answer: never a second action.
    const rid = b.rid ? String(b.token || '') + ':' + b.rid : '';
    if (rid && this.rids[rid]) return json({ ...this.rids[rid].res, repeat: true });
    if (!KINDS.includes(kind)) return json({ ok: false, error: 'unknown action' }, 400);
    if (OWNER_ONLY.has(kind) && role !== 'owner') return json({ ok: false, error: 'owner only' }, 403);
    if (TRADE_ONLY.has(kind) && this.rec.kind === 'therapy') return json({ ok: false, error: 'not for this account' }, 403);
    const m = this.merged();
    const now = Date.now(), at = new Date(now).toISOString();
    const rlKey = String(b.token || role) + ':' + at.slice(0, 13);
    if ((this.rl[rlKey] || 0) >= RATE_MAX) return json({ ok: false, error: 'too many', message: "You've sent a lot in the last hour. Please wait a little and try again, or email rickey@getbookedoutsolutions.com." }, 429);
    const v = validate(kind, b.data || {}, m);
    if (v.error) return json({ ok: false, error: v.error }, 400);
    this.rl = Object.fromEntries(Object.entries(this.rl).filter(([k]) => k.slice(-13) >= new Date(now - 7200000).toISOString().slice(0, 13)));
    this.rl[rlKey] = (this.rl[rlKey] || 0) + 1;
    const aid = 'a' + now.toString(36).padStart(9, '0') + rand(4);
    const a = { id: aid, cid: this.rec.id, kind, data: v.data, at, due: now + SEND_AFTER, by: role, status: 'pending' };
    if (kind === 'rating' && v.data.stars && v.data.stars <= 3) a.flag = true;
    const res = { ok: true, id: aid, undo_ms: UNDO_MS, undo_until: new Date(now + UNDO_MS).toISOString() };
    // all changes in memory, no await until they are all made
    const tokOps = [];
    a.undo = this.apply(a, res, tokOps);
    this.cs.updated = at;
    this.acts.set(aid, a);
    if (rid) {
      const keep = now - 864e5;
      this.rids = Object.fromEntries(Object.entries(this.rids).filter(([, v]) => v.at > keep));
      this.rids[rid] = { at: now, res };
    }
    const writes = { cs: this.cs, tokens: this.tokens, rl: this.rl, rids: this.rids, ['act:' + aid]: a };
    Object.assign(writes, this.capLists(), this.trimLog(now));
    if (kind === 'staff_link_add' && v.data.email) { const o = { id: 'o' + aid, kind: 'staff', aid, to: v.data.email, name: v.data.name, due: a.due, status: 'pending' }; this.outs.set(o.id, o); writes['out:' + o.id] = o; }
    const dels = Object.keys(writes).filter((k) => k.startsWith('del:'));
    for (const k of dels) delete writes[k];
    for (const op of tokOps) await op(); // the office manager's link exists before the save is confirmed
    await this.storage.put(writes);
    for (const k of dels) await this.storage.delete(k.slice(4));
    await this.arm();
    if (a.flag) res.flag = true;
    return json(res);
  }
  apply(a, res, tokOps) {
    const d = a.data, cs = this.cs, undo = [];
    const item = (key, change) => { undo.push({ item: key, prev: clone(cs.items[key]) ?? null }); cs.items[key] = { ...(cs.items[key] || {}), ...change, at: a.at, by: a.by }; };
    const keep = (field) => undo.push({ field, prev: clone(cs[field]) ?? null });
    switch (a.kind) {
      case 'message': cs.mail = [{ id: a.id, date: a.at, dir: 'in', subject: 'Message from the app', text: d.text }, ...cs.mail]; undo.push({ list: 'mail', remove: a.id }); break;
      case 'priority': cs.priorities = [{ id: a.id, date: a.at, text: d.text, status: 'received' }, ...cs.priorities]; undo.push({ list: 'priorities', remove: a.id }); break;
      case 'approve_post': case 'change_post': item('posts:' + d.item, { status: a.kind === 'approve_post' ? 'approved' : 'change', change: d.text || '' }); break;
      case 'approve_reply': case 'change_reply': item('replies:' + d.item, { status: a.kind === 'approve_reply' ? 'approved' : 'change', change: d.text || '' }); break;
      case 'special':
        if (d.item) item('specials:' + d.item, { status: d.decision === 'approve' ? 'approved' : 'change', change: d.text || '' });
        else { cs.specials = [...cs.specials, { id: a.id, what: d.what, when: d.when, status: 'requested', date: a.at }]; undo.push({ list: 'specials', remove: a.id }); }
        break;
      case 'business_update': keep('business'); cs.business = { ...(cs.business || {}), pending: { ...((cs.business && cs.business.pending) || {}), ...d }, status: 'sent', sent_at: a.at }; break;
      case 'vacation': keep('vacation'); cs.vacation = d.on; break;
      case 'todo_done': item('todo:' + d.item, { done: true }); break;
      case 'addon_interest': item('addons:' + d.item, { interested: true }); break;
      case 'lead_won': item('leads:' + d.item, { status: 'won', amount: d.amount }); break;
      case 'lead_lost': item('leads:' + d.item, { status: 'lost' }); break;
      case 'staff_link_add': {
        const st = newToken();
        undo.push({ staff: clone(this.tokens.staff) ?? null, tok: st });
        this.tokens = { ...this.tokens, staff: { token: st, name: d.name, email: d.email, created: a.at } };
        const cid = this.rec.id;
        tokOps.push(() => putJ(this.env, 'tok:' + st, { cid, role: 'staff' }));
        res.staff_link = `${SITE}/app/${st}/`;
        res.emailed = !!d.email;
        break;
      }
      case 'staff_link_off': {
        const old = this.tokens.staff;
        undo.push({ staff: clone(old), retok: old.token });
        this.tokens = { ...this.tokens, staff: null };
        tokOps.push(() => this.env.KV.delete('tok:' + old.token));
        break;
      }
      case 'pause_request': case 'cancel_request': keep('billing_request'); cs.billing_request = { kind: a.kind, date: a.at, status: 'received' }; break;
      default: break;
    }
    return undo;
  }
  // The action log keeps one year; older finished actions move to one archive key per month.
  trimLog(now) {
    const cut = now - 365 * 864e5, w = {}, byMonth = {};
    for (const [id, a] of this.acts) {
      if (Date.parse(a.at) >= cut || ['pending', 'sending', 'failed'].includes(a.status)) continue;
      (byMonth[a.at.slice(0, 7)] = byMonth[a.at.slice(0, 7)] || []).push(a);
      this.acts.delete(id); w['del:act:' + id] = 1;
    }
    for (const [mo, list] of Object.entries(byMonth)) w[`arch:acts:${mo}:${now}`] = list.map(({ undo, ...x }) => x);
    return w;
  }
  capLists() {
    const w = {};
    for (const f of ['mail', 'priorities']) if (this.cs[f].length > KEEP) { w[`arch:${f}:${new Date(Date.now()).toISOString()}`] = this.cs[f].slice(KEEP); this.cs[f] = this.cs[f].slice(0, KEEP); }
    return w;
  }

  // ---------- Undo: "undone" is set first, in memory, before any await
  async undo(b) {
    const a = this.acts.get(String(b.id || ''));
    if (!a) return json({ ok: false, error: 'unknown action' }, 404);
    if (a.status === 'undone') return json({ ok: true, undone: true });
    if (a.status !== 'pending' || Date.now() - Date.parse(a.at) > UNDO_MS + UNDO_GRACE) return json({ ok: false, error: 'too late to undo' }, 409);
    a.status = 'undone'; a.undone = true; a.undone_at = new Date(Date.now()).toISOString();
    const cs = this.cs, tokOps = [];
    for (const u of a.undo || []) {
      if (u.item) { if (u.prev == null) delete cs.items[u.item]; else cs.items[u.item] = u.prev; }
      else if (u.field) cs[u.field] = u.prev;
      else if (u.list) cs[u.list] = cs[u.list].filter((x) => String(x.id) !== u.remove);
      if ('staff' in u) {
        this.tokens = { ...this.tokens, staff: u.staff };
        if (u.tok) { const t = u.tok; tokOps.push(() => this.env.KV.delete('tok:' + t)); }
        if (u.retok) { const t = u.retok, cid = this.rec.id; tokOps.push(() => putJ(this.env, 'tok:' + t, { cid, role: 'staff' })); }
      }
    }
    const writes = { cs, tokens: this.tokens, ['act:' + a.id]: a };
    for (const [id, o] of this.outs) if (o.aid === a.id && o.status === 'pending') { o.status = 'cancelled'; writes['out:' + id] = o; }
    await this.storage.put(writes);
    for (const op of tokOps) await op();
    return json({ ok: true, undone: true, photos: a.kind === 'photos' ? a.data.count || 0 : 0 });
  }

  // ---------- sending (alarm, and the backup tick). Claim first, then send.
  async process() {
    const now = Date.now(), live = isLive(this.env), probs0 = this.problems;
    const rec = this.merged();
    const stale = (x) => x.status === 'sending' && !this.inflight.has(x.id) && now - (x.claimed_at || 0) > CLAIM_MS;
    for (const a of [...this.acts.values()].sort((x, y) => x.due - y.due)) {
      if (stale(a)) { this.failed(a, 'stopped while sending (restart)', internalEmail(rec, a)); await this.storage.put('act:' + a.id, a); continue; }
      const ready = (a.status === 'pending' && a.due <= now) || (a.status === 'failed' && a.next_try <= now);
      if (!ready) continue;
      const m = internalEmail(rec, a);
      if (!live) { a.status = 'saved'; a.mail = { state: 'would_send', at: new Date(now).toISOString(), to: m.to, subject: m.subject }; await this.storage.put('act:' + a.id, a); continue; }
      a.status = 'sending'; a.claimed_at = now; // the claim: Undo and a second sender both see this and stop
      this.inflight.add(a.id);
      await this.storage.put('act:' + a.id, a);
      const r = await sendMail(this.env, m);
      this.inflight.delete(a.id);
      if (r.ok) { a.status = 'saved'; a.mail = { state: 'sent', at: new Date(Date.now()).toISOString(), to: m.to, subject: m.subject, id: r.id || '' }; }
      else this.failed(a, r.error, m);
      await this.storage.put('act:' + a.id, a);
    }
    for (const o of [...this.outs.values()]) {
      if (stale(o)) { this.failed(o, 'stopped while sending (restart)', { to: o.to || '', subject: o.kind }); await this.storage.put('out:' + o.id, o); continue; }
      const ready = (o.status === 'pending' && o.due <= now) || (o.status === 'failed' && o.next_try <= now);
      if (!ready) continue;
      const parent = o.aid ? this.acts.get(o.aid) : null;
      if (parent && parent.undone) { o.status = 'cancelled'; await this.storage.put('out:' + o.id, o); continue; }
      const m = o.kind === 'lost' ? lostEmail(rec, this.tokens.owner) : staffEmail(rec, o, this.tokens.staff);
      if (!m) { o.status = 'skipped'; await this.storage.put('out:' + o.id, o); continue; }
      if (!live || rec.test) { o.status = 'would_send'; o.subject = m.subject; await this.storage.put('out:' + o.id, o); continue; }
      o.status = 'sending'; o.claimed_at = now;
      this.inflight.add(o.id);
      await this.storage.put('out:' + o.id, o);
      const r = await sendMail(this.env, m);
      this.inflight.delete(o.id);
      if (r.ok) o.status = 'sent'; else this.failed(o, r.error, m);
      await this.storage.put('out:' + o.id, o);
    }
    if (this.problems !== probs0) await this.storage.put('problems', this.problems);
    await this.arm();
  }
  failed(x, error, m) {
    x.tries = (x.tries || 0) + 1;
    x.mail = { state: 'failed', tries: x.tries, error, to: m.to, subject: m.subject };
    if (x.tries >= MAX_TRIES) { x.status = 'gave_up'; this.problem(`${this.rec && this.rec.id} ${x.id} ${x.kind}: gave up after ${x.tries} tries (${error})`, x.id); return; }
    x.status = 'failed';
    x.next_try = Date.now() + BACKOFF_MIN[Math.min(x.tries - 1, BACKOFF_MIN.length - 1)] * 60000;
    if (x.tries === 1) this.problem(`${this.rec && this.rec.id} ${x.id} ${x.kind}: send failed (${error}); retrying`, x.id);
  }
  // One problem entry per action: a later update (gave up) replaces the earlier one.
  problem(text, id = '') { this.problems = [...this.problems.filter((p) => !id || p.id !== id), { id, at: new Date(Date.now()).toISOString(), text: String(text).slice(0, 300) }].slice(-100); }
  async arm() {
    let next = Infinity;
    for (const x of [...this.acts.values(), ...this.outs.values()]) {
      if (x.status === 'pending') next = Math.min(next, x.due);
      if (x.status === 'failed') next = Math.min(next, x.next_try);
      if (x.status === 'sending') next = Math.min(next, (x.claimed_at || 0) + CLAIM_MS + 1000);
    }
    if (next === Infinity) return;
    const cur = await this.storage.getAlarm();
    if (cur == null || cur > next) await this.storage.setAlarm(next);
  }
  async lost() {
    if (!this.rec) return json({ ok: false }, 404);
    const o = { id: 'l' + Date.now().toString(36) + rand(3), kind: 'lost', due: Date.now(), status: 'pending' };
    this.outs.set(o.id, o);
    await this.storage.put('out:' + o.id, o);
    await this.arm();
    return json({ ok: true });
  }

  // ---------- desk reply, reset, status
  async reply(b) {
    const a = this.acts.get(String(b.action || ''));
    if (!this.rec || !a) return json({ ok: false, error: 'unknown action' }, 404);
    const text = str(b.text, 8000), st = ['received', 'planned', 'done'].includes(b.status) ? b.status : 'done';
    const at = new Date(Date.now()).toISOString(), cs = this.cs;
    a.reply = { at, text, status: st };
    if (text) cs.mail = [{ id: 'r' + Date.now().toString(36) + rand(2), date: at, dir: 'out', subject: b.subject ? str(b.subject, 200) : 'Re: ' + (LABEL[a.kind] || a.kind), text }, ...cs.mail];
    if (a.kind === 'priority') cs.priorities = cs.priorities.map((x) => (x.id === a.id ? { ...x, status: st } : x));
    if (a.kind === 'business_update' && st === 'done' && cs.business) cs.business = { values: { ...((cs.business.values) || {}), ...(cs.business.pending || {}) }, status: 'done', done_at: at };
    if (a.kind === 'special' && !a.data.item) cs.specials = cs.specials.map((x) => (x.id === a.id ? { ...x, status: st === 'done' ? 'building' : 'requested' } : x));
    if ((a.kind === 'pause_request' || a.kind === 'cancel_request') && cs.billing_request) cs.billing_request = { ...cs.billing_request, status: st };
    cs.updated = at;
    await this.storage.put({ cs, ['act:' + a.id]: a, ...this.capLists() });
    return json({ ok: true });
  }
  async reset() {
    if (!this.rec) return json({ ok: false, error: 'unknown client' }, 404);
    const old = this.tokens, nt = newToken(), cid = this.rec.id;
    let staff = null;
    if (old.staff) staff = { ...old.staff, token: newToken(), reset: new Date(Date.now()).toISOString() };
    this.tokens = { ...old, owner: nt, staff };
    await this.storage.put('tokens', this.tokens);
    if (old.owner) await this.env.KV.delete('tok:' + old.owner);
    if (old.staff) await this.env.KV.delete('tok:' + old.staff.token);
    await putJ(this.env, 'tok:' + nt, { cid, role: 'owner' });
    if (staff) await putJ(this.env, 'tok:' + staff.token, { cid, role: 'staff' });
    return json({ ok: true, id: cid, link: `${SITE}/app/${nt}/`, staff_link: staff ? `${SITE}/app/${staff.token}/` : undefined });
  }
  status() {
    const now = Date.now(), waiting = [], low = [];
    let queue = 0;
    for (const a of this.acts.values()) {
      if (a.undone) continue;
      if (['pending', 'failed', 'sending'].includes(a.status)) queue++;
      const row = { client: this.rec && this.rec.id, business_name: this.rec && this.rec.business_name, id: a.id, kind: a.kind, at: a.at, flag: !!a.flag, stars: a.data && a.data.stars, mail: a.mail ? a.mail.state : 'queued' };
      if (NEEDS_REPLY.has(a.kind) && !a.reply && businessDue(a.at) < now) waiting.push({ ...row, due: new Date(businessDue(a.at)).toISOString() });
      if (a.flag) low.push({ ...row, replied: !!a.reply, flag: true });
    }
    return { ok: true, waiting, low_ratings: low, problems: this.problems, queue };
  }
}
function emptyCs() { return { items: {}, mail: [], priorities: [], specials: [], business: null, vacation: null, billing_request: null, updated: '' }; }

// Therapy inquiry counts: one source for Home and the Inquiries screen (the record's wins, else counted by Central month).
export function inquiries(m) {
  const w = m.wins || {};
  if (typeof w.leads === 'number') return { this_month: w.leads, last_month: w.prev && typeof w.prev.leads === 'number' ? w.prev.leads : undefined, month: w.month || monthKey(Date.now()) };
  const leads = arr(m.leads);
  if (!leads.length) return null;
  const now = Date.now(), mk = monthKey(now);
  const d0 = chicagoParts(now), lk = (+d0.month === 1 ? `${+d0.year - 1}-12` : `${d0.year}-${String(+d0.month - 1).padStart(2, '0')}`);
  const mon = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(d)) ? String(d).slice(0, 7) : monthKey(Date.parse(d)));
  return { this_month: leads.filter((l) => mon(l.date) === mk).length, last_month: leads.filter((l) => mon(l.date) === lk).length, month: mk };
}

// ================================================================ emails
const oneLine = (s) => String(s || '').replace(/[\r\n]+/g, ' ').trim();
function fmtTime(iso) { try { return new Date(iso).toLocaleString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); } catch { return iso; } }
export function internalEmail(rec, a) {
  const kind = LABEL[a.kind] || a.kind;
  const subject = (SUBJECT_PREFIX + `${oneLine(rec.business_name || rec.id)} - ${kind}`).slice(0, 200);
  const d = a.data || {};
  const lines = [`${oneLine(rec.business_name)} (${rec.id}, ${rec.kind}) sent this from the Booked Out app.`, `What: ${kind}`, `When: ${fmtTime(a.at)}`, `From: ${a.by === 'staff' ? 'office manager link' : 'owner link'}`, ''];
  const detail = { ...d };
  if (d.item) {
    const src = { approve_post: 'posts', change_post: 'posts', approve_reply: 'replies', change_reply: 'replies', special: 'specials' }[a.kind];
    const list = src ? rec.approvals && rec.approvals[src] : { todo_done: rec.todo, addon_interest: rec.addons, lead_won: rec.leads, lead_lost: rec.leads }[a.kind];
    const it = findItem(list, d.item);
    if (it) detail.about = it.title || it.text || it.reviewer || it.what || (rec.kind === 'therapy' ? '' : it.name) || d.item;
  }
  for (const [k, v] of Object.entries(detail)) if (v !== '' && v != null) lines.push(`${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`);
  if (a.kind === 'photos') lines.push('', `Photos are saved. Desk photo viewer (send the x-desk-key header): ${SITE}/api/app/desk/photo?a=${a.id}&n=0 (n up to ${(d.count || 1) - 1}).`);
  if (a.flag) lines.push('', 'LOW RATING (3 stars or less): reply today.');
  if (a.kind === 'referral') lines.push('', 'Sales lead (kind referral). Thank the client within 1 business day.');
  if (a.kind === 'staff_link_add') lines.push('', d.email ? 'Their link is emailed to them by the app (LIVE only).' : 'No email given: the owner copies the link.');
  lines.push('', `Reply in the desk: POST ${SITE}/api/app/desk/reply {"id":"${rec.id}","action":"${a.id}","text":"..."} (answer within 1 business day).`);
  return { from: 'Booked Out App <rickey@getbookedoutsolutions.com>', to: INTERNAL_TO, subject, text: lines.join('\n') };
}
// Branded client-facing email: navy header with the logo, gold accent, one button to the exact screen, plain-text part too.
export function branded({ heading, paras, button, url }) {
  const P = paras.map((p) => `<p style="margin:0 0 16px;font-size:17px;line-height:1.55;color:#0A0F26">${esc(p)}</p>`).join('');
  const html = `<!doctype html><html><body style="margin:0;background:#F6F1E7;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F6F1E7"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#FFFDF7;border-radius:14px;overflow:hidden">
<tr><td style="background:#16204A;padding:18px 24px"><img src="${LOGO}" width="48" height="48" alt="Booked Out" style="vertical-align:middle;border-radius:50%"> <span style="color:#EDB547;font-size:22px;font-weight:bold;vertical-align:middle;margin-left:10px">Booked Out</span></td></tr>
<tr><td style="height:4px;background:#EDB547;line-height:4px;font-size:0">&nbsp;</td></tr>
<tr><td style="padding:24px">
<h1 style="margin:0 0 16px;font-size:24px;line-height:1.25;color:#16204A">${esc(heading)}</h1>${P}
<p style="margin:8px 0 24px"><a href="${esc(url)}" style="display:inline-block;background:#EDB547;color:#140F02;text-decoration:none;font-weight:bold;font-size:18px;padding:14px 26px;border-radius:999px">${esc(button)}</a></p>
<p style="margin:0;font-size:16px;line-height:1.5;color:#4C5168">Rickey Hallor, Booked Out Solutions<br><a href="mailto:rickey@getbookedoutsolutions.com" style="color:#2D3E86">rickey@getbookedoutsolutions.com</a></p>
</td></tr></table></td></tr></table></body></html>`;
  const text = [heading, '', ...paras.flatMap((p) => [p, '']), `${button}: ${url}`, '', 'Rickey Hallor, Booked Out Solutions', 'rickey@getbookedoutsolutions.com'].join('\n');
  return { html, text };
}
export function lostEmail(rec, owner) {
  const to = String(rec.email || '').replace(/[\r\n]+/g, '').trim();
  if (!EMAIL.test(to) || !owner) return null;
  const url = `${SITE}/app/${owner}/`;
  const b = branded({ heading: 'Your Booked Out app link', paras: [`Here is your private link to the Booked Out app for ${oneLine(rec.business_name)}. You asked for it a moment ago.`, 'Keep it private: anyone with the link can see your page.'], button: 'Open my app', url });
  return { from: 'Rickey Hallor <rickey@getbookedoutsolutions.com>', to, subject: 'Your Booked Out app link', ...b };
}
export function staffEmail(rec, o, staff) {
  const to = String(o.to || '').replace(/[\r\n]+/g, '').trim();
  if (!EMAIL.test(to) || !staff || !staff.token) return null;
  const url = `${SITE}/app/${staff.token}/install`; // the install page: put it on their phone, or open it right there
  const b = branded({ heading: `${oneLine(o.name) || 'Hi'}, here is your Booked Out app`, paras: [`${oneLine(rec.business_name)} added you to their Booked Out app. You can approve posts and send us messages from it.`, 'This link is just for you. The button shows you how to put the app on your phone in a few taps, or open it right away.'], button: 'Get my Booked Out app', url });
  return { from: 'Rickey Hallor <rickey@getbookedoutsolutions.com>', to, subject: `Your Booked Out app for ${oneLine(rec.business_name)}`, ...b };
}
// Monthly recap (B41): built here, sent by the desk later (LIVE gated). Only numbers the record holds.
export function recap(rec, owner, month) {
  const w = rec.wins || {};
  const m = month || w.month || monthKey(Date.now());
  const label = new Date(m + '-15T12:00:00Z').toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const link = `${SITE}/app/${owner}/#results/wins`;
  const rows = [];
  for (const [k, name] of [['reviews', 'new Google reviews'], ['leads', rec.kind === 'therapy' ? 'new inquiries' : 'new leads'], ['bookings', 'bookings']]) {
    if (typeof w[k] === 'number') rows.push(`${w[k]} ${name}` + (w.prev && typeof w.prev[k] === 'number' ? ` (last month ${w.prev[k]})` : ''));
  }
  const b = branded({ heading: `Your ${label} results`, paras: [`Here is ${label} for ${oneLine(rec.business_name)}:`, ...(rows.length ? rows : ['Your numbers are on the way.'])], button: 'See all my results', url: link });
  return { to: rec.email || '', subject: `Your ${label} results`, link, would_send: true, ...b };
}
const GMAIL_TOKEN = 'https://oauth2.googleapis.com/token';
const GMAIL_SEND = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const b64 = (s) => { const by = new TextEncoder().encode(s); let bin = ''; for (const x of by) bin += String.fromCharCode(x); return btoa(bin); };
const b64u = (s) => b64(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const wrap76 = (s) => s.replace(/.{1,76}/g, '$&\r\n').trimEnd();
export function mime(m) {
  const hdr = (v) => ((v = String(v).replace(/[\r\n]+/g, ' ')) && /^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${b64(v)}?=`);
  const head = [`From: ${hdr(m.from)}`, `To: ${String(m.to).replace(/[\r\n]+/g, '')}`, `Subject: ${hdr(m.subject)}`, 'MIME-Version: 1.0'];
  if (!m.html) return [...head, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap76(b64(m.text))].join('\r\n');
  const bd = 'bo-' + rand(8);
  return [...head, `Content-Type: multipart/alternative; boundary="${bd}"`, '', `--${bd}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap76(b64(m.text)),
    `--${bd}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap76(b64(m.html)), `--${bd}--`, ''].join('\r\n');
}
async function sendMail(env, m) {
  try {
    if (!isLive(env)) return { ok: false, error: 'LIVE is off' };
    if (!env.GMAIL_CLIENT_ID || !env.GMAIL_CLIENT_SECRET || !env.GMAIL_REFRESH_TOKEN) return { ok: false, error: 'gmail route not set up' };
    const t = await fetch(GMAIL_TOKEN, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: env.GMAIL_CLIENT_ID, client_secret: env.GMAIL_CLIENT_SECRET, refresh_token: env.GMAIL_REFRESH_TOKEN, grant_type: 'refresh_token' }).toString() });
    if (!t.ok) return { ok: false, error: 'gmail token ' + t.status };
    const tok = (await t.json()).access_token;
    const r = await fetch(GMAIL_SEND, { method: 'POST', headers: { authorization: 'Bearer ' + tok, 'content-type': 'application/json' }, body: JSON.stringify({ raw: b64u(mime(m)) }) });
    if (!r.ok) return { ok: false, error: 'gmail send ' + r.status };
    return { ok: true, id: (await r.json()).id || '' };
  } catch (e) { return { ok: false, error: String((e && e.message) || e).slice(0, 200) }; }
}

// ================================================================ pages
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
export const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https: data: blob:; media-src 'self' https:; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const MAILTO = '<a href="mailto:rickey@getbookedoutsolutions.com">rickey@<wbr>getbookedoutsolutions.com</a>';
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
export function shell(v, token, role) {
  const name = v.name || '';
  return `${head('Booked Out - ' + name, token)}
<script id="boot" type="application/json">${bootJson({ token, name, role, kind: v.kind })}</script>
<script src="/assets/clientapp/app.js?v=${ASSET_V}" defer></script>
</head><body>
<div id="loading" class="loading" role="status"><img src="/assets/clientapp/logo.svg" alt="" width="96" height="96"><p class="brand">Booked Out</p><p class="biz">${esc(name)}</p><p class="muted">Loading your app...</p></div>
<div id="app" hidden></div>
<noscript><p class="nojs">Please turn on JavaScript to use the Booked Out app, or email rickey@getbookedoutsolutions.com.</p></noscript>
</body></html>`;
}
export function installPage(v, token) {
  return `${head('Put Booked Out on your phone', token)}
<script id="boot" type="application/json">${bootJson({ token, name: v.name || '' })}</script>
<script src="/assets/clientapp/install.js?v=${ASSET_V}" defer></script>
</head><body class="page">
<header class="pagehead"><img src="/assets/clientapp/logo.svg" alt="Booked Out logo" width="48" height="48"><div><p class="brand">Booked Out</p><p class="biz">${esc(v.name || '')}</p></div></header>
<main class="install" id="install">
<h1>Put Booked Out on your phone</h1>
<p class="lead">Your Booked Out app for your phone and computer: see everything we're doing for your business in one tap. No app store download needed.</p>
<div id="how"></div>
<p><a class="btn ghost" href="/app/${token}/">Open the app here instead</a></p>
</main>
<footer class="foot">${MAILTO}</footer>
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
<footer class="foot">${MAILTO}</footer>
</body></html>`;
}
function gonePage() {
  return `${head("This link isn't working", '')}</head><body class="page">
<header class="pagehead"><img src="/assets/clientapp/logo.svg" alt="Booked Out logo" width="48" height="48"><div><p class="brand">Booked Out</p></div></header>
<main class="install"><h1>This link isn't working</h1><p class="lead">Links can change. Get your newest link by email.</p>
<p><a class="btn" href="/app/lost/">Email me my link</a></p></main>
<footer class="foot">${MAILTO}</footer>
</body></html>`;
}
function html(body, s = 200) {
  return new Response(body, { status: s, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache',
    'content-security-policy': CSP, 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff' } });
}
function json(o, s = 200) {
  return new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' } });
}

// ================================================================ service worker (B12, B40)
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
