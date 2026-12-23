# Deploy notes

## bookedout-freereport (free report form, report pages, 1-business-day clock)

- Worker name: `bookedout-freereport` (on the account's workers.dev subdomain, the same one the other proxied workers use)
- Script: `workers/bookedout-freereport.js` (one ES module, no build step). Compatibility date 2026-11-01 or later.
- KV binding: `KV` = namespace `bookedout-freereport-kv` (id af5c56f58df745f986b252814cd44056)
- DEPLOYED Nov 16 2026 about 5:36 pm Central from the dashboard (code from this branch, LIVE=off, cron every 15 minutes).
  Secrets STATUS_KEY, LOOKUP_URL and LOOKUP_KEY are NOT set yet (status, fill and mark-sent answer 403 until STATUS_KEY is added).
- Cron trigger: `*/15 * * * *` (every 15 minutes)
- Secrets (added in the dashboard, never in this repo):
  - `STATUS_KEY` (long random string; needed for status, mark-sent and fill)
  - `LOOKUP_URL` and `LOOKUP_KEY` (optional; the lookup worker. Without them the Google parts of each report say "pending check")
- Plain variables (optional):
  - `LIVE` = `off` (default). Leave it off until GO LIVE. While off, nothing is ever sent to a business owner.
- Routes: none on the worker itself. On Cloudflare Pages the site's `_worker.js` passes these paths to it
  (on the Netlify fallback, `_redirects` does the same):
  - `/api/free-report`, `/api/free-report/*`, `/r/*`
- No host forms and no alert emails (Nov 16 Pages move). Every lead is kept in KV as `lead:<id>` (no expiry);
  clock trouble goes to `watch:` entries (warn = 75% of the clock, problem = overdue) that the watchdog reads from
  `GET /api/free-report/status?k=...` (`watch` and `problems`).
- 2-agent check and automatic send (Nov 16 night; Rickey's Nov 16 4:46 pm rule: no check by Rickey):
  built report -> checker 1 pass -> checker 2 pass (a different agent, same report version) -> sent to the owner by the
  picked route, only when `LIVE` = `on`. A fail sets status `held` and writes a `problem` watch entry; a fill after a check
  clears both marks. A failed send writes a `problem` watch entry and is tried again every 15 minutes. Fake TEST shops
  are never sent. Nothing emails Rickey.
- Send route settings (add only when the route is being set up; all secrets in the dashboard):
  - `SEND_ROUTE` = `gmail` (picked), `cloudflare` or `resend` (backups). `SEND_FROM` optional
    (default `Rickey Hallor <rickey@getbookedoutsolutions.com>`).
  - gmail: `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN` (an OAuth client in our own Google Cloud
    project, scope `https://www.googleapis.com/auth/gmail.send` only, consent given once by rickey@getbookedoutsolutions.com).
  - cloudflare: a `send_email` binding named `EMAIL` (Cloudflare Email Sending, Workers Paid). Check the binding's call
    shape on Cloudflare's docs before switching to it.
  - resend: `RESEND_KEY` (domain verified in Resend first; read Resend's acceptable-use policy first).
- Check after deploy: `GET /api/free-report/ping` returns `{"ok":true,"live":false}`.
- Tests: `node workers/test-freereport.mjs` (no network, fake shop only).

Endpoints for later jobs (all need `k` = STATUS_KEY):
- `GET /api/free-report/status?k=...` open requests, soonest due first, with check marks, `needs`, `watch`, `problems`
- `GET /api/free-report/review?k=...` reports waiting for the 2-agent check (status built, held or checked), each with
  `hash`, `sections` (the lookup data), `needs` ("checker 1", "checker 2", "send" or "fill pending sections first")
- `POST /api/free-report/check` `{"id":"fr-...","k":"...","checker":1,"agent":"checker-1-<run id>","result":"pass|fail","hash":"<hash read>","notes":"..."}`
  - 409 when: the hash is old, the report still has pending sections (pass), checker 2 passes before checker 1,
    or both slots would carry the same agent name.
- `POST /api/free-report/mark-sent` `{"id":"fr-...","k":"..."}` (only for a report sent some other way; recorded as manual)
- `POST /api/free-report/fill` `{"id":"fr-...","k":"...","section":"ai|booking|category|google|reviews","data":{...}}`
  - ai: `{"question":"...","chatgpt":{"named":true,"correct":true,"note":""},"gemini":{...}}`
  - booking: `{"score":7,"fixes":["...","...","..."]}`
  - category: `{"main_category":"...","big_job":"...","match":false,"note":""}`

## getbookedoutsolutions.com on Cloudflare Pages (Nov 16)

- Pages project `getbookedoutsolutions`, connected to this repo (production branch `main`), no build command,
  build output `sites/getbookedoutsolutions.com`. A merge to `main` deploys by itself.
- `sites/getbookedoutsolutions.com/_worker.js` is the front door: it passes `/connect*`, `/c/*`, `/api/client-answer*`,
  `/api/free-report*` and `/r/*` to our workers (Pages `_redirects` can't proxy to another address) and adds the noindex
  headers. Everything else is the static site. Tests: `node workers/test-pages-frontdoor.mjs`.
- `_routes.json` limits the front door to those paths (static pages never run it, so they use no worker requests).
- `tools/make_manifest.py` leaves `_worker.js` and `_routes.json` out of files.json so the Netlify fallback never serves it.

### Live switch (Nov 16 2026, about 5:55 pm Central)
- getbookedoutsolutions.com and www now point at the Pages project (proxied CNAMEs to getbookedoutsolutions.pages.dev).
  www goes to the bare address by the zone Redirect Rule "Redirect from WWW to root" (301, path and query kept).
- Zone Worker routes (so the proxied paths work even before this PR is merged, and stay as a second path after):
  `getbookedoutsolutions.com/api/free-report*` and `/r/*` -> bookedout-freereport;
  `/c/*` and `/api/client-answer*` -> bookedout-answers; `/connect` and `/connect/*` -> bookedout-connect.
- Email records were not touched (MX smtp.google.com, SPF, google._domainkey DKIM, _dmarc, MailerLite DKIM CNAME,
  verification TXTs, wildcard CNAME to uixie.porkbun.com).
- Fallback until Nov 23: put the bare-address records back to A 75.2.60.5 and A 99.83.231.61 (DNS only) and www back to
  CNAME getbookedoutsolutions.netlify.app (DNS only). The Netlify project bookedout-solutions is untouched.

## Free report follow-ups (Nov 20 2026, PR "free report follow-up sequence")

- Wording is LOCKED in `workers/freereport-followups-seq.js` (Salesperson brain wrote it; Hormozi, Platten and owner clones 8+;
  a fresh second agent PASS 8.5/8.5). Full text and grades: Drive "FREE REPORT FOLLOW-UP SEQUENCE - locked v4 (Nov 20)".
- Logic: `workers/freereport-followups.js`. The worker starts a sequence when a report is SENT (key `fu:<id>`), and the cron
  runs `fuTick` after the normal tick.
- Cold (website form, or `rec.source = "cold_email"`): business days 1, 3, 7, 12, 18 after the report, then the not-now ladder
  (2, 6, 12 weeks after the last main step) and up to 2 quarterly re-run offers. Warm (`rec.warm = true`, optional
  `rec.introducer`): business days 2, 7, 12, then the same ladder.
- Each email: same Gmail thread (threadId + In-Reply-To), subject "Re: <report subject>", one per owner per day, not before the
  hour the report went out, business days only, Thanksgiving and Christmas slide. Every fact comes from his own report; a step
  that can't be filled truthfully goes to its fallback or is skipped. No price, no links but his report link.
- Switches: `FOLLOWUPS` = `off` (default). Nothing goes unless `FOLLOWUPS` = `on` AND `LIVE` = `on`.
- Stop rules: any message in the thread that is not ours (a reply or a bounce) stops it forever; `stop:<email>` stops it.
- Knowing there is no reply: the token today has `gmail.send` only, so the thread read fails and every step HOLDS (watch entry)
  unless the inbox job posts `{action:"clear"}` for that owner within the last 30 minutes. The report email now carries our
  own Message-ID, so follow-ups set In-Reply-To even without the thread read (check on the first live send that Gmail kept it). To make it fully automatic, the same
  OAuth client needs `gmail.readonly` added and consent given once by rickey@getbookedoutsolutions.com (a Rickey sign-in step).
- Endpoint: `POST /api/free-report/followup {id, k, action}` with action `stop` (any reply, "no", bounce, anger, paid/started),
  `later` (he said later / check back: main steps end, ladder starts today), `clear` (inbox checked, no reply), `status` (plan).
- Deploy: the dashboard editor takes one file, so run `node workers/build-freereport-bundle.mjs` and paste
  `workers/dist/bookedout-freereport.bundle.js`. Tests: `node workers/test-freereport.mjs`, `node workers/test-freereport-followups.mjs`,
  and the same two with `BUNDLE=1` against the bundle.

## bookedout-clientapp (the Booked Out client app, Dec 2 2026 build, branch `dec2-client-app`)

One installable web app on our site, one private link per client (`getbookedoutsolutions.com/app/<token>/`), no sign-in.
The app's look and code are static files on Pages (`sites/getbookedoutsolutions.com/assets/clientapp/`); the worker serves
the per-client page, manifest, data, service worker and the API. NOT deployed yet.

- Worker name: `bookedout-clientapp`. Script: `workers/bookedout-clientapp.js` (one ES module, no build step). Compatibility date 2026-11-01 or later. Workers Paid plan.
- Durable Object (one per client, holds all client state, the action log, the email queue and the alarm that sends):
  - class `ClientRoom`, binding `CLIENT_DO`, SQLite storage backend (values up to 2 MB).
  - first migration: tag `v1`, `new_sqlite_classes = ["ClientRoom"]`. In wrangler terms:
    `[[durable_objects.bindings]] name = "CLIENT_DO"  class_name = "ClientRoom"` and
    `[[migrations]] tag = "v1"  new_sqlite_classes = ["ClientRoom"]`.
  - Why: a Durable Object runs one request at a time and every change is made in memory then saved with no other await in
    between, so owner + office manager + desk taps at the same moment never undo each other. Undo marks "undone" before
    anything else; the send step claims "sending" before calling Gmail; so an undone action never sends and nothing sends twice.
- KV binding: `KV` = a NEW namespace `bookedout-clientapp-kv`. Used only for link token -> client id (`tok:`), email -> client
  id (`email:`), the client list (`clients`), lost-link counters (`lostrate:`, `lostip:`, `lostpeer:`) and client photos
  (`photo:`, too big for Durable Object values; 180 days). The 30-actions-an-hour counter lives in each client's room.
- Sending: each action waits 10 s for Undo, then the client's Durable Object alarm (set for that due time) emails
  rickey@getbookedoutsolutions.com with subject `CLIENT - REPLY NOW: <business name> - <action>` (make a Gmail filter on that
  prefix -> label `CLIENT - REPLY NOW`). A failed send retries after 1, 2, 5, 10, 30, 60, 60... minutes and stops after 10
  tries; each failing action has exactly one entry on the problems list (status endpoint). A "sending" claim older than
  2 minutes (the room restarted in the middle of a send) counts as a failed try and is retried the same way.
  Known limit (accepted): if the room restarts in the tiny gap AFTER Gmail accepted a message but BEFORE the room saved
  "sent", that action is retried after 2 minutes and Rickey gets the same internal email twice (Gmail's send API has no
  idempotency key, and a marker can't be saved before Gmail answers). Never more than twice; client-facing emails share
  the same rare case. The duplicate is harmless (same subject, same action id in the text).
- Each app send carries a request id (`rid`); a resend of the same request within a day returns the first answer and never
  makes a second action (photos are saved under that one action id).
- The action log keeps one year; older finished actions move to one archive key per month (`arch:acts:<YYYY-MM>:<time>`).
- Cron trigger (backup only, the alarms do the work): `*/5 * * * *`. It asks each client's room to send anything overdue.
- Desk content and client state are kept apart: a desk save (`desk/record`) never resets what the client already did (approved,
  asked for a change, to-do done, add-on interest, lead won/lost, their messages and priorities, vacation). To reset one item on
  purpose, send that item with `"force": true`. Reusing an item id for different content (a post's text or title, a reply,
  a to-do's text, a lead's name or phone...) is refused with 409 and the id, unless that item has `"force": true`.
- Weekly approval cap: at most 5 new posts + specials shown per Mon-Sun week (Central); the rest are scheduled for following
  weeks and appear on their own (no write needed). Google review replies are never held (CLIENT WORK RULES 4b).
- Limits: 30 app actions per link per hour; action body 6 MB max (checked from content-length); lost-link 3 per email per day
  and 10 per visitor IP per hour. The visitor IP: the Pages front door (`_worker.js`) copies the visitor's CF-Connecting-IP
  into `x-bo-client-ip` (and drops any copy the visitor sent), because Cloudflare sets its own CF-Connecting-IP on the
  front door's call. Someone calling the workers.dev address directly could fake `x-bo-client-ip`, so the direct caller's
  own CF-Connecting-IP is also capped (300 an hour; every front-door request shares that address, hence the higher cap).
- App pages send a strict Content-Security-Policy (no inline script or style; only our own files; post pictures may be https).
- Client-facing emails (branded: navy header with the logo, gold accent, one button to the exact screen, plain-text part):
  - lost-link email: sent right away when the client asks for it. This is a client-requested exception to the 8 am - 6 pm
    business-hours rule (it answers their own request seconds earlier).
  - office manager link: emailed to the manager when the owner gives an email (after the 10 s Undo window).
  - monthly recap: built by `desk/recap`; sending is the desk's job.
  All of them go out only with LIVE on, and never for `test:true` records.
- Plain variable: `LIVE` = `off` (default). While off nothing is sent at all (marked `would_send`). Turn on only at GO LIVE.
- Secrets (dashboard only, never in this repo):
  - `STATUS_KEY` (long random string; the desk sends it in the `x-desk-key` header; nothing else is accepted)
  - `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN` (the same gmail.send OAuth client as bookedout-freereport)
- Front door: `_worker.js` already passes `/app`, `/app/*` and `/api/app*` to `https://bookedout-clientapp.rickey-38a.workers.dev`
  (noindex, no-referrer). `_routes.json` includes `/app` and `/app/*` (`/api/*` was already there).
- Check after deploy: `GET /api/app/ping` returns `{"ok":true,"live":false}`.

Desk endpoints (header `x-desk-key: <STATUS_KEY>` on every call):
- `POST /api/app/desk/record {record}` upsert one client (`id`, `kind` trade|therapy|own, `business_name`, `email`, and any of
  wins, since, visits, feed, leads, reports, coming, approvals{posts,replies,specials}, special_options, correspondence, priorities,
  business, todo, paperwork, billing, addons, help). Returns the private link, install link and how many items are `held` for
  later weeks. Tokens are never taken from the desk. Card fields are stripped; therapy lead names, contact, notes and call
  details are stripped on save. See `workers/clientapp-fixtures.json` (FAKE data).
- `POST /api/app/desk/reply {id, action, text, status?}` reply to an action (adds to the client's Emails, clears it from the
  1-business-day list; `status` received|planned|done moves Priorities, marks My Business "Updated everywhere", etc.).
- `POST /api/app/desk/reset {id}` new private link and a new office manager link (if one is on); the old ones stop at once.
- `GET /api/app/desk/actions?id=` activity log; `GET /api/app/desk/photo?a=<action id>&n=0..4` one photo;
  `GET /api/app/desk/recap?id=&month=YYYY-MM` recap (text + branded HTML + Results link); `GET /api/app/desk/clients`.
- `GET /api/app/status` daily backup check for Rickey's app: `waiting` (no reply after 1 business day, Mon to Fri Central;
  only kinds that need an answer: message, priority, rating, business_update, photos, special, referral, pause_request,
  cancel_request, change_post, change_reply, addon_interest, staff_link_add),
  `low_ratings` (3 stars or less, `flag:true`), `problems`, `queue`.

Install guide (D4): `https://getbookedoutsolutions.com/help/app_install/` ("Put the Booked Out app on your phone": iPhone Safari,
Android Chrome, and opened-inside-an-email-app steps, with screenshots). The app's More > How-to help list comes from each
client's record, so the desk adds this to every client's `help` list:
`{ "title": "Put the Booked Out app on your phone", "url": "https://getbookedoutsolutions.com/help/app_install/", "kind": "guide" }`.
Screenshots are made from the local preview with the FAKE test client only: `node tools/make_app_install_shots.mjs`, then
`python3 tools/make_guides.py` and `python3 tools/make_manifest.py` (guide text lives in `clients/guides.json`).
Package pages (price-*, first-shop-*, *-what-you-get), welcome.html and start pages (clients with `"app": true` in
`clients/start.json`) list the app as an included extra with this exact line: "Your Booked Out app for your phone and
computer: see everything we're doing for your business in one tap. No app store download needed."

New paid client's app page (B5, Dec 23 2026): add `{ "id": "<engine client_id>", "kind": "trade|therapy|own",
"business_name": "<business name>" }` to `clients/app.json` (nothing else: the tool refuses any other field), run
`python3 tools/make_app_records.py`, merge, then the desk saves `clients/app/<id>.record.json` with
`POST /api/app/desk/record` adding the owner's email from the private roster at save time. Open the returned link: it must
show the business name. Then the link goes into the ENGINE file `data/client_record_links.json` (never into this repo), which
lets the Day 30 close carry it. Tests: `python3 tools/test_make_app_records.py`, `node workers/test-clientapp-starter.mjs`.

Phone notifications (web push) are a TODO stub in the service worker; email is the alert for now.

Tests (no network; KV and Durable Objects are emulated in memory by `workers/clientapp-devserver.mjs`):
`node workers/test-clientapp.mjs`, `node workers/test-pages-frontdoor.mjs`, and the headless UI test
`node workers/test-clientapp-ui.mjs` (Playwright + Chromium already installed; screenshots go to `../clientapp-shots/`).
Local preview with fake data: `node workers/clientapp-devserver.mjs` then open the printed links.

## bookedout-signup (sign-up: intake page, Square webhook, Dec 7 2026, board row 5, branch `step5-intake-webhook-dec7`)

The bos-sites half of engine step 5 (`booked_out/signups.py`). NOT deployed. Nothing here charges, refunds, pauses or
changes anything in Square: the worker makes no outgoing requests at all.

- Worker name: `bookedout-signup`. Script: `workers/bookedout-signup.js` (one ES module, no build step). Compatibility date 2026-11-01 or later.
- KV binding: `KV` = a NEW namespace `bookedout-signup-kv`. Keys: `in:<sha256 of intake token>` (open intake; never the raw
  token), `insub:<subscription id>`, `form:<subscription id>` (a sent form for the engine), `sqsub:`, `sqcust:`, `sqpay:`,
  `sqlog:<time>:<event id>`, `sqev:<event id>` (90 days, for idempotency), `rate:<ip>:<hour>`.
- Secrets (dashboard, never in this repo): `SIGNUP_KEY` (long random string; the engine's key), `SQUARE_WEBHOOK_SIGNATURE_KEY`
  (Square Developer dashboard -> the app -> Webhooks -> this subscription's signature key).
- Plain variable: `SQUARE_WEBHOOK_URL` = `https://getbookedoutsolutions.com/api/square/webhook` (must match Square exactly; it is part of the signature).
- Square webhook subscription to register (production, API version 2024-10-17 or later), URL as above, events:
  `subscription.created`, `subscription.updated`, `customer.created`, `customer.updated`, `payment.created`, `payment.updated`,
  `invoice.payment_made`. (Pause and cancel arrive as `subscription.updated` with status PAUSED / CANCELED.)
- Routes: the Pages front door (`_worker.js`) passes `/intake`, `/intake/*`, `/api/square/webhook` and `/api/signup/*` here.
- Check after deploy: `GET /api/signup/ping` -> `{"ok":true,"webhook_ready":true,"key_set":true}`. Then Square's "Send test event":
  answers 200 and shows up in the export.

How the engine uses it (all need `k` = SIGNUP_KEY):
- `GET /api/signup/square-export?k=...` -> `{"subscriptions":[...],"customers":{id:{...}},"payments":[...],"events":[...]}`.
  This is the shape of `signups.JsonFileSource`: save it to a file and run `signups.process(JsonFileSource(path), root, today)`.
  New ACTIVE / PENDING subscriptions become sign-ups; CANCELED / DEACTIVATED / PAUSED reach `sync_status`.
- `POST /api/signup/intake-open {k, subscription_id, token_sha, csrf, prefill:{email, owner_first, shop}, payahead, test}`
  right after `start_onboarding` / `set_email`: token_sha and csrf straight from the onboarding record; `payahead` =
  `pickpage.payahead_for(pkg, wave_group, position)` for THIS client, or null. The page shows the 6-month choice only when
  that dict passes the same checks as `billing.payahead_compare` (answer has `payahead_refused: true` otherwise).
  Refused (409) while Square shows the subscription stopped. A new token for the same subscription closes the old link.
- `POST /api/signup/intake-status {k, subscription_id, status}` with canceled / paused / intake_done / closed: link dead.
  (A Square cancel or pause through the webhook closes it too; nothing ever reopens it.)
- `GET /api/signup/intakes?k=...` -> sent forms not yet acked: `{subscription_id, token_sha, csrf, form:{15 engine fields},
  plan:"monthly"|"payahead6", payahead:{price, monthly, six_month_cost, saves, free_days}|null, intake_on}`.
  `POST /api/signup/intake-ack {k, subscription_id}` once filed.
- ENGINE TODO (not in this repo): `signups.accept_intake` looks a record up by the RAW token, which this worker never keeps.
  The engine needs a small reader that accepts by `token_sha` (same checks: csrf, status awaiting_intake, validate_intake),
  and a pay-ahead choice made here must go through `agree_and_pay(plan="payahead6", via="intake")` rules: nothing is charged on the
  intake page; Core only (the only pay-ahead link, cDMFuH4v): we email the link and the one charge is taken when he pays it; until
  then Square keeps the every-30-days plan (a live chat swaps it at GO LIVE).
- Tests: `node workers/test-signup.mjs` (no network; signature vector made by the engine's own `verify_webhook`; all 24
  pay-ahead combos from `pickpage.payahead_for`, in `workers/signup-payahead-fixtures.json`, regenerated Dec 14 from engine r3d) and `node workers/test-pages-frontdoor.mjs`.

## bookedout-answers: private repo (Dec 22 2026)

- Client pages load from this repo. While it is public nothing is needed. Before it goes private, add the secret `GITHUB_TOKEN`
  to the worker: a fine-grained GitHub token for this one repo, Contents = read only. Never in this repo.
- Order: deploy this code, add the secret, check `/c/<token>/` for every live client, then make the repo private, then check again.
- If the token expires, pages fall back to the older copy saved in KV (`html:<token>`). Renew it before its end date.
- Also reads the public repo: worker `bookedout-siteops` (new site jobs only) and any scheduled job that clones without access.
