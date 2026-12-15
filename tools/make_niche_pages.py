"""Build one landing page per sub-niche (Dec 7 2026, round 2 after check 2 failed).

Every section on a niche page is written for that niche from tools/niche_map.json:
hero, why quotes go quiet, what brings them back, the example follow-up, the job math,
timing, the Booked Back Bundle, the Friday report rows and the closing call to action.
Nothing is copied from the trade page except the logo, fonts, styles and footer facts.

Rules this file enforces (Rickey Dec 7 3:46 pm and 4:02 pm, POST CTA doc):
- ONE call to action, at the end: the free report. No calculator button, package buttons,
  Booker, phone ask or newsletter. The trade price page is a plain footer link only.
- Each page links only its own trade's price page (no mixing).
- Example names are marked Example. No invented stats, clients or results; no promises.
Run: python3 tools/make_niche_pages.py   (writes sites/getbookedoutsolutions.com/<slug>.html)
"""
import html, json, pathlib, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent / "sites" / "getbookedoutsolutions.com"
MAP = pathlib.Path(__file__).resolve().parent / "niche_map.json"
LIVE = "https://getbookedoutsolutions.com"
TRADE_TITLE = {"plumbing": "Plumbing", "electrical": "Electrical", "hvac": "Heating and Air"}
ACC = {"plumbing": "#3CC6B4", "electrical": "#EDB547", "hvac": "#8EA4FF"}
e = html.escape


def money(n: float) -> str:
    return f"${n:,.0f}"


def cta_href(n: dict) -> str:
    return f"{n['trade']}-free-look.html?trade={n['trade']}&amp;niche={n['slug']}"


def bundle_items(n: dict) -> list:
    if n.get("bundle"):
        return n["bundle"]
    j = n.get("niche_job") or n["story"]["job"]   # round 3: the niche, not the one example job
    return [
        f"Old {j} quotes that went quiet get a short, useful follow-up in your voice.",
        "Past customers hear from you before the season that matters for this work.",
        "Homes near the jobs you just finished get a postcard.",
        "Your reviews answered, your Google profile kept complete, and a leads list for your area.",
        "A one-page report every Friday, in your own numbers.",
    ]


def page(n: dict) -> str:
    s, m = n["story"], n["math"]
    word = m.get("word", "quotes")
    one = "proposal" if word == "proposals" else "quote"
    back = m["count"] / 20
    quiet = "".join(f'<div class="sz-card"><span class="sz-n">0{i}</span><b>{e(q["h"])}</b><p>{e(q["p"])}</p></div>' for i, q in enumerate(n["quiet"], 1))
    works = "".join(f'<div class="sz-card"><span class="sz-n">0{i}</span><b>{e(w["h"])}</b><p>{e(w["p"])}</p></div>' for i, w in enumerate(n["works"], 1))
    timing = "".join(f'<div class="sz-card"><span class="sz-n">0{i}</span><b>{e(t["b"])}</b><p>{e(t["p"])}</p></div>' for i, t in enumerate(n["timing"], 1))
    chips = "".join(f'<span class="sq">{e(q)}</span>' for q in n["searches"])
    bundle = "".join(f"<li>{e(b)}</li>" for b in bundle_items(n))
    rows = "".join(f'<li><b>{e(r[0])}</b><span class="st {"booked" if r[1] in ("Booked", "Approved") else "replied"}">{e(r[1])}</span><span>{e(r[2])}</span></li>' for r in n["report"])
    ex = e(n["example"])
    title = f"For {n['who']} | Booked Out Solutions"
    bundle_h = n.get("bundle_h") or f"We bring back the {n.get('niche_job') or s['job']} jobs you almost had."
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta content="width=device-width,initial-scale=1" name="viewport"/>
<title>{e(title)}</title>
<meta content="{e(n['meta'])}" name="description"/>
<link href="{LIVE}/{n['slug']}" rel="canonical"/>
<meta content="#040815" name="theme-color"/>
<link href="favicon.svg" rel="icon" type="image/svg+xml"/>
<meta content="Booked Out Solutions" property="og:site_name"/>
<meta content="{e(title)}" property="og:title"/>
<meta content="{e(n['meta'])}" property="og:description"/>
<meta content="{LIVE}/img/share.jpg" property="og:image"/>
<link as="font" crossorigin="" href="fonts/bricolage-grotesque.woff2" rel="preload" type="font/woff2"/>
<link as="font" crossorigin="" href="fonts/instrument-sans.woff2" rel="preload" type="font/woff2"/>
<link href="styles.css?v=1115h" rel="stylesheet"/><link href="assets/theme.css?v=1207a" rel="stylesheet"/>
<style>.np-hero{{padding:72px 0 56px}}.np-hero .np-grid{{display:grid;grid-template-columns:1.2fr 1fr;gap:40px;align-items:center}}.np-hero img{{width:100%;height:auto;border-radius:20px}}
.np-feed{{display:flex;flex-direction:column;gap:12px;max-width:560px;margin:0 auto;padding:20px;border-radius:20px;background:#f6f1e7}}.np-feed .msg.in{{color:#16204A}}.np-feed .msg small{{font-size:12px;line-height:1.4}}.np-feed .msg{{opacity:1;transform:none;position:static;visibility:visible;max-width:92%}}
.np-math{{max-width:640px;margin:0 auto;font-size:18px;line-height:1.7}}.np-list{{max-width:720px;margin:0 auto;padding-left:20px;list-style:disc;font-size:17px;line-height:1.7}}
.sz{{display:grid;grid-template-columns:repeat(3,1fr);gap:18px}}@media(max-width:820px){{.np-hero .np-grid,.sz{{grid-template-columns:1fr}}}}</style>
</head>
<body>
<header class="top"><div class="wrap"><a aria-label="Booked Out Solutions, {e(TRADE_TITLE[n['trade']])} home" class="logo" href="{n['trade']}.html"><img alt="" height="38" src="img/logo-96.png" width="38"/><span class="bo-word"><b>BOOKED OUT</b><span>SOLUTIONS</span></span></a></div></header>
<main>
<section class="sec dark np-hero t-{n['trade']}" style="--tacc:{ACC[n['trade']]}"><div class="wrap"><div class="np-grid">
<div><span class="kicker"><i></i>For {e(n['who'])}</span>
<h1>{e(n['h1'])}</h1>
<p class="lead">{e(n['lead'])}</p></div>
<div><img alt="{e(n['img_alt'])}" decoding="async" height="563" src="img/{n['img']}" width="1000"/></div>
</div></div></section>

<section class="sec white" id="quiet"><div class="wrap">
<div class="head"><span class="kicker"><i></i>The problem</span><h2>{e(n['quiet_h'])}</h2><p class="lead">{e(n['quiet_p'])}</p></div>
<div class="sz">{quiet}</div>
</div></section>

<section class="sec" id="works"><div class="wrap">
<div class="head"><span class="kicker"><i></i>What works</span><h2>{e(n['works_h'])}</h2><p class="lead">You can do all three yourself. Most owners just don't have the time between jobs.</p></div>
<div class="sz">{works}</div>
</div></section>

<section class="sec story" id="story"><div class="wrap">
<div class="head"><span class="kicker"><i></i>What a follow-up looks like</span><h2>A {e(s['job'])} {one} that went quiet. Then didn't.</h2>
<p class="lead"><b>Example.</b> {ex} is an example business and {e(s['contact'])} is an example customer. The {one} was {e(s['age'])} old.</p></div>
<div class="np-feed">
<div class="msg sys show">No reply for {e(s['age'])}</div>
<div class="msg out show"><small>From Mike at {ex} · Example</small>{e(s['out'])}</div>
<div class="msg in show"><small>{e(s['contact'])} R. · Example</small>{e(s['in'])}</div>
<div class="msg win show"><span class="stamp">{'APPROVED' if word == 'proposals' else 'BOOKED'}</span><br/>{e(s['win'])}</div>
</div>
</div></section>

<section class="sec dark" id="math"><div class="wrap">
<div class="head"><span class="kicker"><i></i>The plain math</span><h2>What your old {e(s['job'])} {word} add up to.</h2>
<p class="lead">Example numbers. Swap in your own: how many {word} went quiet in the last 90 days, and your usual price.</p></div>
<div class="np-math">
<p>{m['count']} quiet {word} × {money(m['price'])} each = <b>{money(m['count'] * m['price'])}</b> of work you already priced.</p>
<p>If 1 in 20 of them came back after a second note, that is {back:g} {'job' if back == 1 else 'jobs'}, or about <b>{money(back * m['price'])}</b>.</p>
<p class="fine">That is arithmetic, not a promise. Nobody can promise how many come back, including us.</p>
</div>
</div></section>

<section class="sec white" id="timing"><div class="wrap">
<div class="head"><span class="kicker"><i></i>Timing</span><h2>{e(n['timing_h'])}</h2><p class="lead">The right note at the right time does more than a lot of notes at random times.</p></div>
<div class="sz">{timing}</div>
<div class="sq-wrap" style="margin-top:36px"><p class="bo-label">What people near you type into Google</p><div class="sq-row">{chips}</div>
<p class="muted" style="margin-top:14px;font-size:15px">A complete Google profile that lists this work helps you show up for these searches. Google decides who shows up, so nobody can promise a ranking.</p></div>
</div></section>

<section class="sec" id="bundle"><div class="wrap">
<div class="head"><span class="kicker"><i></i>Booked Back Bundle</span><h2>{e(bundle_h)}</h2><p class="lead">This is what Booked Out Solutions does for {e(n['who'])}, every week, by email.</p></div>
<ul class="np-list">{bundle}</ul>
</div></section>

<section class="sec dark alt" id="report"><div class="wrap">
<div class="head"><span class="kicker"><i></i>Every Friday</span><h2>One page, in your own numbers.</h2>
<p class="lead"><b>Example</b> rows for {ex}, an example business. Every reply is handed to you the same day, and booked jobs are the ones you tell us about, at your own prices.</p></div>
<div class="panel" style="max-width:720px;margin:0 auto"><h4>Old {word} in play · Example</h4><ul class="pipe">{rows}</ul></div>
</div></section>

<section class="sec white" id="straight"><div class="wrap">
<div class="head"><span class="kicker"><i></i>Straight talk</span><h2>What we promise, and what we don't.</h2></div>
<div class="np-list"><p><b>We promise the work.</b> Every follow-up, reply and update in your plan gets done, and you see each one in your Friday report.</p>
<p><b>We don't promise jobs or rankings.</b> Your customers decide, and Google decides who shows up. You see what really happened, in your own numbers.</p>
<p><b>No long-term contract.</b> Reply "cancel" to any email.</p></div>
</div></section>

<section class="sec dark cta" id="report-cta"><div class="wrap">
<h2>{e(n['cta_h'])}</h2>
<p class="lead">Get your free report at getbookedoutsolutions.com. It's in your inbox within one business day, built from your real Google listing, and yours to keep.</p>
<div class="btn-row"><a class="btn" href="{cta_href(n)}">Get your free report</a></div>
</div></section>
</main>
<footer><div class="wrap">
<div class="cols">
<div><h3>Booked Out Solutions</h3><p>hello@getbookedoutsolutions.com</p><p>Working with local service businesses everywhere, by phone, email and online.</p></div>
<div><h3>Good to know</h3><div class="links"><a href="price-{n['trade']}.html">Prices for {e(n['trade_word'])} shops</a><a href="{n['trade']}-terms.html">Terms in plain words</a><a href="{n['trade']}-privacy.html">Privacy</a><a href="{n['trade']}-how-we-use-ai.html">How we use AI</a></div></div>
<div><h3>Opt out</h3><p>Got an email from us and don't want another? Reply "stop", or email <a href="mailto:hello@getbookedoutsolutions.com?subject=stop">hello@getbookedoutsolutions.com</a>, and you're off the list for good.</p></div>
</div>
<p class="legal">© 2026 Booked Out Solutions. <span class="credit" style="display:block">Screens, messages and numbers marked Example show how the work looks. {ex} is an example business. Photos are free-license stock from Unsplash and do not show our clients.</span></p>
</div></footer>
</body>
</html>
"""


def main() -> int:
    data = json.loads(MAP.read_text())
    for n in data["pages"]:
        (ROOT / f"{n['slug']}.html").write_text(page(n))
        print(n["slug"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
