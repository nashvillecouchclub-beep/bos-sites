"""Picture card for one approved client social post (Dec 2 2026).

Usage:
  python3 tools/make_client_post_card.py --client stones-river \
      --title "Feeling more like roommates?" \
      --line "Small rituals, done on purpose, can help couples feel close again." \
      --out /mnt/user-data/outputs/sr-fb-2026-12-01.jpg

Writes a 1080x1350 JPEG (Facebook feed size). Needs Playwright (Chromium) and Pillow.
Brand looks live in BRANDS below; add a new client there the day they sign.
Card rules (every client): no people, no client stories, the short line must stay
inside the client's approved post text (no new claims, no promised results).
"""
import argparse, asyncio, base64, html, os
from PIL import Image
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

def b64(path):
    return base64.b64encode(open(os.path.join(ROOT, path), 'rb').read()).decode()

BRANDS = {
    'stones-river': {
        'name': 'Stones River Therapy and Wellness',
        'footer_left': 'stonesrivertherapy.com',
        'footer_right': 'Murfreesboro, TN · Video for adults across Tennessee',
        'fonts': {
            'title': 'sites/stonesrivertherapy.com/assets/fonts/cg-500.woff2',
            'body300': 'sites/stonesrivertherapy.com/assets/fonts/jost-300.woff2',
            'body400': 'sites/stonesrivertherapy.com/assets/fonts/jost-400.woff2',
        },
        'logo': 'sites/stonesrivertherapy.com/logo/flower-only.svg',
        'paper': '#EFE7DD', 'ink': '#2F2826', 'title': '#47343C', 'accent': '#6A4E57',
        'hill1': '#9AA67C', 'hill2': '#7E8A64',
    },
}

def card_html(b, title, line):
    f = b['fonts']
    return f'''<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{{font-family:T;src:url(data:font/woff2;base64,{b64(f['title'])})}}
@font-face{{font-family:B;font-weight:300;src:url(data:font/woff2;base64,{b64(f['body300'])})}}
@font-face{{font-family:B;font-weight:400;src:url(data:font/woff2;base64,{b64(f['body400'])})}}
html,body{{margin:0}}
.c{{width:1080px;height:1350px;background:{b['paper']};position:relative;box-sizing:border-box;padding:110px 100px;color:{b['ink']};font-family:B;overflow:hidden}}
.f{{position:absolute;inset:36px;border:1.5px solid {b['accent']};opacity:.45}}
.logo{{position:absolute;top:120px;left:92px;width:110px}}
.k{{font-weight:400;letter-spacing:.28em;font-size:24px;text-transform:uppercase;color:{b['accent']};margin-top:250px}}
h1{{font-family:T;font-weight:500;font-size:104px;line-height:1.04;margin:42px 0 0;color:{b['title']}}}
.l{{font-weight:300;font-size:38px;line-height:1.45;margin-top:56px;max-width:820px}}
.r{{position:absolute;left:0;right:0;bottom:0;height:300px}}
.ft{{position:absolute;left:100px;right:100px;bottom:330px;display:flex;justify-content:space-between;font-size:22px;letter-spacing:.06em;color:{b['accent']}}}
</style></head><body><div class="c"><div class="f"></div>
<img class="logo" src="data:image/svg+xml;base64,{b64(b['logo'])}">
<div class="k">{html.escape(b['name'])}</div>
<h1>{html.escape(title)}</h1>
<div class="l">{html.escape(line)}</div>
<svg class="r" viewBox="0 0 1080 300" preserveAspectRatio="none"><path d="M0 170 C220 120 380 230 560 180 S900 120 1080 165 L1080 300 L0 300Z" fill="{b['hill1']}" opacity=".35"/><path d="M0 215 C260 175 420 265 620 222 S920 180 1080 210 L1080 300 L0 300Z" fill="{b['hill2']}" opacity=".45"/><ellipse cx="250" cy="250" rx="34" ry="16" fill="{b['accent']}" opacity=".35"/><ellipse cx="310" cy="262" rx="22" ry="11" fill="{b['accent']}" opacity=".3"/><ellipse cx="820" cy="245" rx="28" ry="13" fill="{b['accent']}" opacity=".3"/></svg>
<div class="ft"><span>{html.escape(b['footer_left'])}</span><span>{html.escape(b['footer_right'])}</span></div>
</div></body></html>'''

async def render(doc, out):
    async with async_playwright() as pw:
        br = await pw.chromium.launch()
        pg = await br.new_page(viewport={'width': 1080, 'height': 1350})
        await pg.set_content(doc)
        await pg.wait_for_timeout(600)
        png = out + '.png'
        await pg.screenshot(path=png)
        await br.close()
    Image.open(png).convert('RGB').save(out, quality=92)
    os.remove(png)

if __name__ == '__main__':
    a = argparse.ArgumentParser()
    a.add_argument('--client', required=True, choices=sorted(BRANDS))
    a.add_argument('--title', required=True)
    a.add_argument('--line', required=True)
    a.add_argument('--out', required=True)
    o = a.parse_args()
    if len(o.title) > 60:
        raise SystemExit('title too long for the card (60 characters max)')
    asyncio.run(render(card_html(BRANDS[o.client], o.title, o.line), o.out))
    print(o.out)
