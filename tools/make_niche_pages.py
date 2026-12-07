"""Build one landing page per sub-niche from the trade page (Dec 7 2026, Rickey 4:02 pm item 7).

Each page = the trade page with: niche title/meta, niche hero, niche example shop,
a niche education section (their words, their problem), the Booked Back Bundle,
the trade's own price page only, and the free report as the one ask.
Run: python3 tools/make_niche_pages.py   (writes sites/getbookedoutsolutions.com/<slug>.html)
"""
import html, json, pathlib, re, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent / "sites" / "getbookedoutsolutions.com"
MAP = pathlib.Path(__file__).resolve().parent / "niche_map.json"
EXAMPLE = {"plumbing": "Smith Plumbing", "electrical": "Smith Electric", "hvac": "Smith Heating"}


def section(n: dict) -> str:
    e = html.escape
    tips = "".join(f'<li><b>{e(t["h"])}</b> {e(t["p"])}</li>' for t in n["tips"])
    return f"""
<!--niche-dec7--><section class="sec white" id="niche" aria-label="For {e(n['who'])}"><div class="wrap">
<div class="head"><span class="kicker"><i></i>For {e(n['who'])}</span><h2>{e(n['problem_h'])}</h2><p class="lead">{e(n['problem_p'])}</p></div>
<ol class="after">{tips}</ol>
<div class="glass" style="padding:22px;border-radius:16px;margin-top:24px"><p><b>Example, {e(n['example'])}:</b> {e(n['example_p'])}</p></div>
<div class="head" style="margin-top:40px"><span class="kicker"><i></i>Booked Back Bundle</span><h2>We bring back the {e(n['jobs'])} you almost had.</h2>
<p class="lead">Old quotes that went quiet, past customers and the homes near your jobs. On top of that, your reviews, Google profile, leads list, postcards and a one-page report every Friday.</p>
<p class="fine"><a href="price-{n['trade']}.html">See what it costs for {e(n['trade_word'])} shops</a></p></div>
</div></section>
"""


def build(n: dict) -> str:
    src = (ROOT / f"{n['trade']}.html").read_text()
    old_title = re.search(r"<title>(.*?)</title>", src).group(1)
    new_title = f"Booked Out for {n['who']} | Booked Out Solutions"
    s = src.replace(old_title, html.escape(new_title))
    s = re.sub(r'(<meta content=")[^"]*(" name="description"/>)', lambda m: m.group(1) + html.escape(n["meta"]) + m.group(2), s, count=1)
    s = re.sub(r'(<meta content=")[^"]*(" property="og:description"/>)', lambda m: m.group(1) + html.escape(n["meta"]) + m.group(2), s, count=1)
    s = re.sub(r'(<span class="kicker"><i></i>)Booked Out for [^<]*(</span>)', lambda m: m.group(1) + "Booked Out for " + html.escape(n["who"]) + m.group(2), s, count=1)
    s = re.sub(r"<h1>.*?</h1>", f'<h1>Get your {html.escape(n["jobs"])} <span class="g">booked out</span> for weeks.</h1>', s, count=1, flags=re.S)
    s = re.sub(r'(<p class="lead">)Every owner dreams of it:[^<]*(</p>)', lambda m: m.group(1) + html.escape(n["lead"]) + m.group(2), s, count=1)
    s = s.replace(EXAMPLE[n["trade"]], n["example"])
    s = re.sub(r'(<section class="sec dark cta"><div class="wrap">\s*<h2 class="rv">)[^<]*(</h2>)', lambda m: m.group(1) + html.escape(n["cta_h"]) + m.group(2), s, count=1)
    i = s.index('<section aria-label="The basics" class="trust">')
    s = s[:i] + section(n) + s[i:]
    return s


def main() -> int:
    data = json.loads(MAP.read_text())
    out = []
    for n in data["pages"]:
        p = ROOT / f"{n['slug']}.html"
        p.write_text(build(n))
        out.append(p.name)
    print("\n".join(out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
