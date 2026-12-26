// Booked Out Solutions - sign-up worker "bookedout-signup" (Dec 7 2026, board row 5, step 5).
//
// The bos-sites half of the sign-up flow. The engine on the Mac mini (booked_out/signups.py) is the source of truth;
// this worker only holds what the engine gives it and what Square and the owner send, until the engine pulls it.
//
// 1. The intake page, reached from the link in the intake-link email: getbookedoutsolutions.com/intake/<token>
//    (signups._issue_intake builds exactly that link). The engine keeps ONLY sha256(token); so does this worker.
//    The raw token is never stored here: the page hashes the token in the address and looks up `in:<sha>`.
//    - The engine pushes each open intake (POST /api/signup/intake-open) with the token hash, its csrf, the prefill
//      (email, first name, business) and its pay-ahead offer: the dict pickpage.payahead_for() returned for THIS client,
//      or null. The page shows the 6-month pay-ahead choice only when that dict is there AND passes payaheadOffered() below (Core only)
//      (the same checks as billing.payahead_compare); otherwise the choice is hidden and a posted "payahead6" is refused.
//    - Form rules = onboarding.INTAKE_SPEC: csrf, honeypot (bot_field), 10 posts per IP per hour, noindex, escaped output,
//      field names / max lengths / required = onboarding.INTAKE_FIELDS, the same email check as validate_intake.
//    - A sent form is kept as `form:<subscription id>` for the engine to pull (GET /api/signup/intakes) and the link
//      goes dead at once. The engine then runs its own accept step (csrf echoed, so it can check it again).
//    - A cancel or pause (from Square through the webhook, or pushed by the engine) makes the link dead too, like
//      signups.sync_status. An ACTIVE event after that never reopens it (the engine flags it for a live chat).
// 2. POST /api/square/webhook: Square's signed events. Checked exactly like signups.verify_webhook:
//    base64(HMAC-SHA256(signature key, notification URL + raw body)) == x-square-hmacsha256-signature.
//    Idempotent on event_id (`sqev:<id>`); subscriptions kept by highest version. Stored in the shape the engine's free
//    fallback reads (signups.JsonFileSource): GET /api/signup/square-export returns
//    {"subscriptions": [...], "customers": {id: {...}}, "payments": [...], "events": [...]}; the engine saves it to a file
//    and runs signups.process(JsonFileSource(path)). This worker NEVER calls Square and never charges, refunds,
//    pauses or changes anything: it makes no outgoing requests at all.
//
// Secrets (Cloudflare secrets, never in this file):
//   SIGNUP_KEY                    the engine's key for /api/signup/* (long random string)
//   SQUARE_WEBHOOK_SIGNATURE_KEY  from the Square Developer dashboard, Webhooks, this subscription's signature key
// Plain variable:
//   SQUARE_WEBHOOK_URL            exactly the URL registered in Square: https://getbookedoutsolutions.com/api/square/webhook
// Binding: KV = namespace bookedout-signup-kv.
// Without SQUARE_WEBHOOK_SIGNATURE_KEY or SQUARE_WEBHOOK_URL the webhook answers 503 (fail closed, nothing stored).
// Without SIGNUP_KEY every /api/signup/* call except ping answers 403.

export const INTAKE_FIELDS = [ // = booked_out/onboarding.py INTAKE_FIELDS (names, max_len, required), plus plain labels
  { name: 'shop', max_len: 120, required: true, label: 'Business name' },
  { name: 'owner_first', max_len: 40, required: true, label: 'Your first name' },
  { name: 'email', max_len: 120, required: true, label: 'Email for our updates', type: 'email' },
  { name: 'phone', max_len: 20, required: true, label: 'Business phone number', type: 'tel' },
  { name: 'answer_hours', max_len: 80, required: true, label: 'Hours your phone is answered', hint: 'For example: Mon to Fri 7 am to 6 pm, Sat 8 to noon' },
  { name: 'service_area_zips', max_len: 400, required: true, label: 'ZIP codes you serve', hint: 'List them with commas', area: true },
  { name: 'services', max_len: 600, required: true, label: 'The work you do', hint: 'For example: furnace repair, AC installs, water heaters', area: true },
  { name: 'never_offer', max_len: 400, required: false, label: 'Work you never want offered', area: true },
  { name: 'emergency_number', max_len: 20, required: false, label: 'After-hours or emergency number', type: 'tel' },
  { name: 'avg_job', max_len: 12, required: false, label: 'Your average job, in dollars', mode: 'numeric' },
  { name: 'big_ticket_line', max_len: 12, required: false, label: 'A big job for you starts at, in dollars', mode: 'numeric' },
  { name: 'who_decides', max_len: 80, required: true, label: 'Who says yes to a job' },
  { name: 'who_calls_back', max_len: 80, required: true, label: 'Who calls customers back' },
  { name: 'calendar_shared', max_len: 5, required: false, label: 'Will you share your work calendar with us?', choice: ['yes', 'no'] },
  { name: 'software', max_len: 60, required: false, label: 'Software you use for jobs or quotes' },
  // Dec 26 2026 (Rickey yes): his own words, used only in his own Day 30 email. Optional.
  { name: 'his_problem', max_len: 160, required: false, label: 'What problem do you most want fixed?', hint: 'One sentence, in your own words. For example: my quotes go quiet and I never have time to follow up' },
  { name: 'his_problem_cost', max_len: 160, required: false, label: 'What does that problem cost you?', hint: 'Your best guess is fine. For example: about 3 jobs a month' },
];
export const RATE_PER_IP_HOUR = 10;              // INTAKE_SPEC rate_limit_per_ip_per_hour
export const STOP = { CANCELED: 'canceled', DEACTIVATED: 'canceled', PAUSED: 'paused' }; // = signups.STOP_STATUSES
export const LOCATION_ID = 'LM57M0K7H6S2N';      // = signups.LOCATION_ID (others are stored but flagged)
const EVENT_TTL = 60 * 60 * 24 * 90;             // Square retries for up to 3 days; keep event ids 90 days
const MAX_BODY = 256 * 1024;

const enc = new TextEncoder();
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
export const sha256hex = async (t) => hex(await crypto.subtle.digest('SHA-256', enc.encode(t)));
export function sameText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0;
}
const b64 = (buf) => { let s = ''; for (const c of new Uint8Array(buf)) s += String.fromCharCode(c); return btoa(s); };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' } });
const keyOk = (env, k) => !!env.SIGNUP_KEY && sameText(String(k || ''), env.SIGNUP_KEY);
const TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;      // secrets.token_urlsafe(18) = 24 characters
const SID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const SHA_RE = /^[0-9a-f]{64}$/;

// ------------------------------------------------------------------ Square signature (= signups.verify_webhook)
export async function verifySquare(rawBody, signature, signatureKey, notificationUrl) {
  if (!signature || !signatureKey || !notificationUrl) return false;
  const k = await crypto.subtle.importKey('raw', enc.encode(signatureKey), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const body = new Uint8Array(rawBody);
  const url = enc.encode(notificationUrl);
  const msg = new Uint8Array(url.length + body.length); msg.set(url); msg.set(body, url.length);
  const want = b64(await crypto.subtle.sign('HMAC', k, msg));
  return sameText(want, signature);
}

// ------------------------------------------------------------------ pay-ahead (= billing.payahead_compare checks)
// pa is pickpage.payahead_for()'s dict for THIS client, pushed by the engine. Any doubt -> false -> choice hidden.
export function payaheadOk(pa) {
  if (!pa || typeof pa !== 'object' || pa.plan !== 'payahead6' || pa.months !== 6) return false;
  const pos = (x) => typeof x === 'number' && Number.isFinite(x) && x > 0;
  const { price, monthly, month_prices: m, six_month_cost: six, saves } = pa;
  if (!pos(price) || !pos(monthly) || !Array.isArray(m) || m.length !== 6 || !m.every(pos)) return false;
  const sum = (a) => Math.round(a.reduce((s, x) => s + x, 0) * 100) / 100;
  if (sum(m) !== six || price >= six || price > 6 * monthly) return false;
  if (Math.round((six - price) * 100) / 100 !== saves || !(saves > 0)) return false;
  if (pa.six_monthly !== undefined && pa.six_monthly !== six) return false;
  if (m[5] !== monthly) return false;                                  // his last covered month is his full price
  if (!!pa.pay_for_5 !== (price <= sum(m.slice(0, 5)))) return false;   // "pay for 5" only when true for him
  if (![30, 60].includes(pa.free_days)) return false;
  if (typeof pa.line !== 'string' || !pa.line.includes(money(price)) || !pa.line.includes(money(monthly))) return false;
  if (!pa.pay_for_5 && /pay for 5/i.test(pa.line)) return false;
  return true;
}
// Only Core has a pay-ahead Square link (square.link/u/cDMFuH4v, $2,485, Rickey Dec 14 3:42 pm). Ads / Metro Lock / Complete have none,
// so the intake page never offers them a pay-ahead choice (fail closed: anything that is not Core's exact numbers is hidden).
export const CORE_PAYAHEAD = { price: 2485, monthly: 497 };
export const payaheadOffered = (pa) => payaheadOk(pa) && pa.price === CORE_PAYAHEAD.price && pa.monthly === CORE_PAYAHEAD.monthly;
// The intake page comes AFTER a monthly Square sign-up and never charges (engine agree_and_pay via="intake": charged 0).
export const paLine = (pa) => `${money(pa.price)} covers your first 6 paid months, which start after your ${pa.free_days} free days ` +
  `(${pa.pay_for_5 ? 'pay for 5, get 6; ' : ''}you save ${money(pa.saves)} next to paying every 30 days).`;
export const payaheadTerms = (pa) => `If you pick 6 months ahead, we email you the secure Square pay-ahead link, and the one ${money(pa.price)} ` +
  `charge is taken when you pay it. Until you pay it, you stay on every 30 days, as you signed up. That charge never repeats by itself; ` +
  `another 6 months only happens if you reply 1 to choose it. If you paid it and cancel before your free days end, you get the full ` +
  `${money(pa.price)} back.`;

// ------------------------------------------------------------------ page
const LOGO = '<svg aria-hidden="true" class="bo-mark" height="38" viewBox="0 0 100 100" width="38" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="hlg" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#fff3c8"/><stop offset=".45" stop-color="#EDB547"/><stop offset="1" stop-color="#9c6c18"/></linearGradient><linearGradient id="hlt" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#FFD56B"/><stop offset="1" stop-color="#c08a23"/></linearGradient><radialGradient cx=".5" cy=".35" id="hln" r=".7"><stop offset="0" stop-color="#2a3a86"/><stop offset=".7" stop-color="#0e1636"/><stop offset="1" stop-color="#070b20"/></radialGradient></defs><g><circle cx="50" cy="50" fill="url(#hlg)" r="50"/><circle cx="50" cy="50" fill="url(#hln)" r="42"/><g transform="rotate(-6 50 52)"><rect fill="#F6F1E7" height="48" rx="7" width="56" x="22" y="27"/><path d="M22 34a7 7 0 0 1 7-7h42a7 7 0 0 1 7 7v4h-56z" fill="#16204A"/><rect fill="url(#hlg)" height="11" rx="2.5" width="5" x="34" y="21"/><rect fill="url(#hlg)" height="11" rx="2.5" width="5" x="61" y="21"/><rect fill="#e2d8c4" height="14" rx="3" width="22" x="26" y="42"/><path d="M32 45.5l10 7m0 -7l-10 7" stroke="#E5484D" stroke-linecap="round" stroke-width="3"/><rect fill="url(#hlt)" height="14" rx="3" width="22" x="52" y="42"/><rect fill="url(#hlt)" height="14" rx="3" width="22" x="26" y="58"/><rect fill="url(#hlt)" height="14" rx="3" width="22" x="52" y="58"/></g></g></svg>';

export function shell(title, body) {
  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><meta name="theme-color" content="#040815">' +
    `<title>${esc(title)} | Booked Out Solutions</title><link href="/favicon.svg" rel="icon" type="image/svg+xml">` +
    '<link href="/styles.css?v=1115h" rel="stylesheet"><link href="/assets/theme.css?v=1115g" rel="stylesheet">' +
    '<style>.field textarea{min-height:96px}.field .hint{display:block;font-weight:400;font-size:16px;color:var(--muted);margin:-3px 0 7px}' +
    '.field input[type=tel]{width:100%;font:500 19px/1.3 var(--body);padding:15px 16px;border-radius:14px;border:1.5px solid var(--line2);background:#fff;color:var(--text);min-height:56px}' +
    '.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}.err{color:#b3261e;font-weight:600}' +
    '.pick{display:flex;gap:12px;align-items:flex-start;padding:14px 16px;border:1.5px solid var(--line2);border-radius:14px;margin-bottom:10px;background:#fff;font-weight:500}' +
    '.pick input{margin-top:6px;width:22px;height:22px;flex:none}</style></head><body>' +
    '<header class="top"><div class="wrap"><a aria-label="Booked Out Solutions, home" class="logo" href="/">' + LOGO +
    '<span class="bo-word"><b>BOOKED OUT</b><span>SOLUTIONS</span></span></a></div></header><main>' + body +
    '</main><footer><div class="wrap"><p class="legal">Booked Out Solutions, P.O. Box 1166, Smyrna, TN 37167. Questions: ' +
    '<a href="mailto:rickey@getbookedoutsolutions.com">rickey@getbookedoutsolutions.com</a>. <a href="/terms.html">Terms in plain words</a> · ' +
    '<a href="/privacy.html">Privacy</a></p></div></footer></body></html>';
}
const html = (s, status = 200) => new Response(s, { status, headers: {
  'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow',
  'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" } });

export const DEAD_PAGE = () => shell('Link closed', '<section class="hero"><div class="wrap narrow"><h1>This link is closed.</h1>' +
  '<p class="lead">It may already have been used, or it is from an older email. If you still need to send your shop details, reply to the email this link came in, and we will send you a fresh link.</p></div></section>');
export const DONE_PAGE = (first) => shell('Thank you', '<section class="hero"><div class="wrap narrow"><span class="kicker"><i></i>Shop details received</span>' +
  `<h1>Thank you${first ? ', ' + esc(first) : ''}.</h1><p class="lead">We have your shop details. Your next step comes by email from rickey@getbookedoutsolutions.com.</p>` +
  '<p>Need to change something you sent? Just reply to that email and tell us.</p></div></section>');

export function intakePage(token, rec, values = {}, errors = []) {
  const pa = payaheadOffered(rec.payahead) ? rec.payahead : null;
  const v = (n) => esc(values[n] ?? (rec.prefill || {})[n] ?? '');
  const rows = INTAKE_FIELDS.map((f) => {
    const id = 'f-' + f.name; const req = f.required ? ' required' : '';
    const lab = `<label for="${id}">${esc(f.label)}${f.required ? ' *' : ' (if you like)'}</label>` + (f.hint ? `<span class="hint">${esc(f.hint)}</span>` : '');
    if (f.choice) {
      const cur = String(values[f.name] ?? '');
      return `<div class="field">${lab}<select id="${id}" name="${f.name}"><option value="">Choose</option>` +
        f.choice.map((c) => `<option value="${c}"${cur === c ? ' selected' : ''}>${c === 'yes' ? 'Yes' : 'No'}</option>`).join('') + '</select></div>';
    }
    if (f.area) return `<div class="field">${lab}<textarea id="${id}" name="${f.name}" maxlength="${f.max_len}"${req}>${v(f.name)}</textarea></div>`;
    return `<div class="field">${lab}<input id="${id}" name="${f.name}" type="${f.type || 'text'}" maxlength="${f.max_len}"` +
      `${f.mode ? ` inputmode="${f.mode}"` : ''} value="${v(f.name)}"${req}></div>`;
  }).join('');
  const plan = values.plan === 'payahead6' && pa ? 'payahead6' : 'monthly';
  const payBlock = pa ? '<div class="card" style="margin-top:18px"><h3>How do you want to pay?</h3>' +
    `<label class="pick"><input type="radio" name="plan" value="monthly"${plan === 'monthly' ? ' checked' : ''}><span>Every 30 days, as you signed up. Nothing changes.</span></label>` +
    `<label class="pick"><input type="radio" name="plan" value="payahead6"${plan === 'payahead6' ? ' checked' : ''}><span><b>6 months ahead.</b> ${esc(paLine(pa))}</span></label>` +
    `<p class="fine" style="margin:8px 0 0">${esc(payaheadTerms(pa))} Nothing is charged on this page, whichever you pick.</p></div>` : '';
  const errBlock = errors.length ? `<div class="card" role="alert" style="margin-bottom:18px"><p class="err" style="margin:0">Please check: ${esc(errors.join('; '))}.</p></div>` : '';
  return shell('Your shop details', '<section class="hero"><div class="wrap narrow"><span class="kicker"><i></i>Step 1 of your start list</span>' +
    '<h1>Tell us about your shop.</h1><p class="lead">About 6 minutes, one time. We use these answers to set up your work, so nothing gets guessed. Fields with * are needed.</p></div></section>' +
    `<section class="sec white"><div class="wrap narrow">${errBlock}<form method="post" action="/intake/${esc(token)}" autocomplete="on">` +
    `<input type="hidden" name="csrf" value="${esc(rec.csrf)}"><div class="hp" aria-hidden="true"><label>Leave this empty<input name="bot_field" tabindex="-1" autocomplete="off"></label></div>` +
    rows + payBlock + '<div class="btn-row" style="margin-top:22px"><button class="btn" type="submit">Send my shop details</button></div>' +
    '<p class="fine" style="margin-top:14px">We use these answers only to set up your work with us, and we never sell them.</p></form></div></section>');
}

// = onboarding.validate_intake
export function validateIntake(form) {
  const out = [];
  for (const f of INTAKE_FIELDS) {
    const v = String(form[f.name] ?? '');
    if (f.required && !v.trim()) out.push(`${f.label} is missing`);
    if (v.length > f.max_len) out.push(`${f.label} is too long`);
  }
  if (form.email && !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(form.email)) out.push('the email looks wrong');
  return out;
}

async function rateOk(env, ip, now) {
  const k = `rate:${ip || 'none'}:${Math.floor(now / 3600000)}`;
  const n = Number(await env.KV.get(k)) || 0;
  if (n >= RATE_PER_IP_HOUR) return false;
  await env.KV.put(k, String(n + 1), { expirationTtl: 7200 });
  return true;
}

async function intakeRoute(req, env, token, now) {
  if (!TOKEN_RE.test(token)) return html(DEAD_PAGE(), 404);
  const sha = await sha256hex(token);
  const raw = await env.KV.get('in:' + sha);
  const rec = raw ? JSON.parse(raw) : null;
  if (!rec || rec.status !== 'awaiting_intake') return html(DEAD_PAGE(), 404);
  if (req.method === 'GET' || req.method === 'HEAD') return html(intakePage(token, rec));
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const ip = req.headers.get('x-bo-client-ip') || req.headers.get('cf-connecting-ip') || '';
  if (!(await rateOk(env, ip, now))) return html(shell('Please wait', '<section class="hero"><div class="wrap narrow"><h1>Please wait a little.</h1><p class="lead">Too many tries from this connection in the last hour. Please try again later, or reply to our email.</p></div></section>'), 429);
  const len = Number(req.headers.get('content-length') || 0);
  if (len > 64 * 1024) return new Response('Too large', { status: 413 });
  const fd = new URLSearchParams(await req.text());
  const form = Object.fromEntries([...fd.entries()]);
  if (form.bot_field) return html(DONE_PAGE(''));                    // honeypot: quiet OK, nothing kept
  if (!sameText(String(form.csrf || ''), String(rec.csrf || ''))) return html(DEAD_PAGE(), 403);
  const clean = Object.fromEntries(INTAKE_FIELDS.map((f) => [f.name, String(form[f.name] ?? '').trim()]));
  const errs = validateIntake(clean);
  const pa = payaheadOffered(rec.payahead) ? rec.payahead : null;
  const plan = form.plan || 'monthly';
  if (plan !== 'monthly' && !(plan === 'payahead6' && pa)) errs.push('that way to pay is not offered for your plan');
  if (errs.length) return html(intakePage(token, rec, { ...clean, plan }, errs), 400);
  const sub = {
    subscription_id: rec.subscription_id, token_sha: sha, csrf: rec.csrf, form: clean, plan,
    payahead: plan === 'payahead6' ? { price: pa.price, monthly: pa.monthly, six_month_cost: pa.six_month_cost, saves: pa.saves, free_days: pa.free_days } : null,
    test: !!rec.test, intake_on: new Date(now).toISOString(), acked: false,
  };
  await env.KV.put('form:' + rec.subscription_id, JSON.stringify(sub));
  rec.status = 'intake_sent'; rec.intake_on = sub.intake_on;
  await env.KV.put('in:' + sha, JSON.stringify(rec));                 // link is dead from now on
  return html(DONE_PAGE(clean.owner_first));
}

// ------------------------------------------------------------------ Square webhook
async function closeIntakeFor(env, sid, status, why, now) {
  const sha = await env.KV.get('insub:' + sid);
  if (!sha) return false;
  const raw = await env.KV.get('in:' + sha);
  if (!raw) return false;
  const rec = JSON.parse(raw);
  if (rec.status !== 'awaiting_intake') return false;
  rec.status = status; rec.closed_why = why; rec.closed_on = new Date(now).toISOString();
  await env.KV.put('in:' + sha, JSON.stringify(rec));
  return true;
}

export async function squareWebhook(req, env, now) {
  if (!env.SQUARE_WEBHOOK_SIGNATURE_KEY || !env.SQUARE_WEBHOOK_URL) return json({ ok: false, why: 'webhook not set up' }, 503);
  const len = Number(req.headers.get('content-length') || 0);
  if (len > MAX_BODY) return json({ ok: false, why: 'too large' }, 413);
  const raw = await req.arrayBuffer();
  if (raw.byteLength > MAX_BODY) return json({ ok: false, why: 'too large' }, 413);
  const sig = req.headers.get('x-square-hmacsha256-signature') || '';
  if (!(await verifySquare(raw, sig, env.SQUARE_WEBHOOK_SIGNATURE_KEY, env.SQUARE_WEBHOOK_URL))) return json({ ok: false, why: 'bad signature' }, 403);
  let ev; try { ev = JSON.parse(new TextDecoder().decode(raw)); } catch { return json({ ok: false, why: 'not json' }, 400); }
  const id = String(ev.event_id || '');
  if (!id || id.length > 100) return json({ ok: false, why: 'no event_id' }, 400);
  if (await env.KV.get('sqev:' + id)) return json({ ok: true, duplicate: true });
  const type = String(ev.type || '');
  const obj = (ev.data && ev.data.object) || {};
  const at = String(ev.created_at || new Date(now).toISOString());
  const log = { event_id: id, type, created_at: at, received: new Date(now).toISOString() };
  if (obj.subscription && obj.subscription.id) {
    const s = obj.subscription;
    log.subscription_id = s.id; log.status = s.status || '';
    const old = await env.KV.get('sqsub:' + s.id);
    const prev = old ? JSON.parse(old) : null;
    const newer = !prev || (Number(s.version ?? -1) > Number(prev.subscription.version ?? -1)) ||
      (Number(s.version ?? -1) === Number(prev.subscription.version ?? -1) && at >= prev.event_at);
    if (newer) await env.KV.put('sqsub:' + s.id, JSON.stringify({ subscription: s, event_at: at, event_id: id }));
    else log.older = true;                                          // an out-of-order older copy never wins
    if (newer && STOP[s.status]) log.intake_closed = await closeIntakeFor(env, s.id, STOP[s.status], `Square ${s.status}`, now);
    if (s.location_id && s.location_id !== LOCATION_ID) log.other_location = true;
  } else if (obj.customer && obj.customer.id) {
    const c = obj.customer;
    log.customer_id = c.id;
    const keep = { id: c.id, email_address: c.email_address || '', given_name: c.given_name || '', family_name: c.family_name || '',
      company_name: c.company_name || '', phone_number: c.phone_number || '', updated_at: c.updated_at || at };
    const old = await env.KV.get('sqcust:' + c.id);
    if (!old || (JSON.parse(old).updated_at || '') <= keep.updated_at) await env.KV.put('sqcust:' + c.id, JSON.stringify(keep));
  } else if (obj.payment && obj.payment.id) {
    const p = obj.payment;                                          // kept for the books; read only, never acted on
    log.payment_id = p.id; log.status = p.status || '';
    const keep = { id: p.id, status: p.status || '', amount_money: p.amount_money || null, customer_id: p.customer_id || '',
      order_id: p.order_id || '', location_id: p.location_id || '', created_at: p.created_at || '', updated_at: p.updated_at || at };
    const old = await env.KV.get('sqpay:' + p.id);
    if (!old || (JSON.parse(old).updated_at || '') <= keep.updated_at) await env.KV.put('sqpay:' + p.id, JSON.stringify(keep));
  } else if (obj.invoice && obj.invoice.id) {
    log.invoice_id = obj.invoice.id; log.status = obj.invoice.status || '';
    log.subscription_id = obj.invoice.subscription_id || undefined;
  } else {
    log.unhandled = true;                                           // stored in the event list only
  }
  await env.KV.put(`sqlog:${at}:${id}`, JSON.stringify(log));
  await env.KV.put('sqev:' + id, '1', { expirationTtl: EVENT_TTL });
  return json({ ok: true });
}

// ------------------------------------------------------------------ engine endpoints (all need SIGNUP_KEY)
async function listAll(env, prefix) {
  const out = []; let cursor;
  for (let i = 0; i < 50; i++) {
    const r = await env.KV.list({ prefix, cursor });
    out.push(...r.keys.map((k) => k.name));
    if (r.list_complete !== false || !r.cursor) break;
    cursor = r.cursor;
  }
  return out;
}

export async function squareExport(env) {
  const subscriptions = [], customers = {}, payments = [], events = [];
  for (const k of await listAll(env, 'sqsub:')) subscriptions.push(JSON.parse(await env.KV.get(k)).subscription);
  for (const k of await listAll(env, 'sqcust:')) { const c = JSON.parse(await env.KV.get(k)); customers[c.id] = c; }
  for (const k of await listAll(env, 'sqpay:')) payments.push(JSON.parse(await env.KV.get(k)));
  for (const k of (await listAll(env, 'sqlog:')).slice(-500)) events.push(JSON.parse(await env.KV.get(k)));
  return { subscriptions, customers, payments, events, source: 'bookedout-signup webhook store' };
}

async function engineApi(req, env, path, now) {
  if (path === '/api/signup/ping') return json({ ok: true, webhook_ready: !!(env.SQUARE_WEBHOOK_SIGNATURE_KEY && env.SQUARE_WEBHOOK_URL), key_set: !!env.SIGNUP_KEY });
  const url = new URL(req.url);
  let body = {};
  if (req.method === 'POST') { try { body = await req.json(); } catch { return json({ ok: false, why: 'not json' }, 400); } }
  const k = req.method === 'POST' ? body.k : url.searchParams.get('k');
  if (!keyOk(env, k)) return json({ ok: false, why: 'key' }, 403);

  if (path === '/api/signup/square-export' && req.method === 'GET') return json(await squareExport(env));

  if (path === '/api/signup/intake-open' && req.method === 'POST') {
    const { subscription_id: sid, token_sha: sha, csrf, prefill = {}, payahead = null, test = false } = body;
    if (!SID_RE.test(String(sid || '')) || !SHA_RE.test(String(sha || '')) || typeof csrf !== 'string' || csrf.length < 16 || csrf.length > 64)
      return json({ ok: false, why: 'needs subscription_id, token_sha (sha256 hex) and csrf' }, 400);
    const sq = await env.KV.get('sqsub:' + sid);
    const sqStatus = sq ? JSON.parse(sq).subscription.status : '';
    if (STOP[sqStatus]) return json({ ok: false, why: `Square shows ${sqStatus}: not opened` }, 409);
    // check2-signup-wire-pr50-dec7 MUST: a token hash that was ever used never reopens (intake_sent, canceled, paused,
    // intake_done, closed, replaced). Only a NEW token (a new hash) can open a link again.
    const existing = await env.KV.get('in:' + sha);
    if (existing && JSON.parse(existing).status !== 'awaiting_intake')
      return json({ ok: false, why: `this link is ${JSON.parse(existing).status}: never reopened (send a new token)` }, 409);
    const oldSha = await env.KV.get('insub:' + sid);
    if (oldSha && oldSha !== sha) {                                  // a fresh token (set_email) replaces the old link
      const o = await env.KV.get('in:' + oldSha);
      if (o) { const r = JSON.parse(o); if (r.status === 'awaiting_intake') { r.status = 'replaced'; await env.KV.put('in:' + oldSha, JSON.stringify(r)); } }
    }
    const pre = { email: String(prefill.email || '').slice(0, 120), owner_first: String(prefill.owner_first || '').slice(0, 40), shop: String(prefill.shop || '').slice(0, 120) };
    const rec = { subscription_id: sid, csrf, prefill: pre, payahead: payaheadOffered(payahead) ? payahead : null, test: !!test,
      status: 'awaiting_intake', opened: new Date(now).toISOString() };
    await env.KV.put('in:' + sha, JSON.stringify(rec));
    await env.KV.put('insub:' + sid, sha);
    return json({ ok: true, payahead_shown: !!rec.payahead, payahead_refused: !!payahead && !rec.payahead });
  }

  if (path === '/api/signup/intake-status' && req.method === 'POST') {
    const { subscription_id: sid, status } = body;
    if (!SID_RE.test(String(sid || '')) || !['canceled', 'paused', 'intake_done', 'closed'].includes(status)) return json({ ok: false, why: 'bad input' }, 400);
    const sha = await env.KV.get('insub:' + sid);
    const raw = sha && (await env.KV.get('in:' + sha));
    if (!raw) return json({ ok: false, why: 'unknown subscription' }, 404);
    const rec = JSON.parse(raw); rec.status = status; rec.closed_on = new Date(now).toISOString();
    await env.KV.put('in:' + sha, JSON.stringify(rec));
    return json({ ok: true });                                      // never reopens: only an intake-open with a new token does
  }

  if (path === '/api/signup/intakes' && req.method === 'GET') {
    const all = url.searchParams.get('all') === '1';
    const out = [];
    for (const key of await listAll(env, 'form:')) { const f = JSON.parse(await env.KV.get(key)); if (all || !f.acked) out.push(f); }
    return json({ intakes: out });
  }

  if (path === '/api/signup/intake-ack' && req.method === 'POST') {
    const sid = String(body.subscription_id || '');
    const raw = SID_RE.test(sid) && (await env.KV.get('form:' + sid));
    if (!raw) return json({ ok: false, why: 'unknown subscription' }, 404);
    const f = JSON.parse(raw); f.acked = true; f.acked_on = new Date(now).toISOString();
    await env.KV.put('form:' + sid, JSON.stringify(f));
    return json({ ok: true });
  }
  return json({ ok: false, why: 'not found' }, 404);
}

// ------------------------------------------------------------------ router
export async function handle(req, env, now = Date.now()) {
  const url = new URL(req.url);
  const path = url.pathname;
  const m = path.match(/^\/intake\/([^/]+)\/?$/);
  if (m) return intakeRoute(req, env, m[1], now);
  if (path === '/intake' || path === '/intake/') return html(DEAD_PAGE(), 404);
  if (path === '/api/square/webhook') {
    if (req.method !== 'POST') return json({ ok: false }, 405);
    return squareWebhook(req, env, now);
  }
  if (path.startsWith('/api/signup/')) return engineApi(req, env, path, now);
  return json({ ok: false, why: 'not found' }, 404);
}

export default { fetch: (req, env) => handle(req, env) };
