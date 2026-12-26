"""BRAND TEMPLATE STUDIO - short motion videos (9:16, 1080x1920, 30 fps), captions burned in, original music, brand motion.

  python3 content-system/studio/video.py <brand> <script.json> <out.mp4>

script.json (the content machine writes it):
 {"tipno": 7, "kicker": "PHONE CALLS", "hook": "A missed call is a missed job",
  "problem": "Most callers who hit voicemail don't leave a message.",
  "steps": [{"big": "Text back fast", "small": "Within 5 minutes, from a real name"}, ... 3 steps],
  "example": "Sorry we missed your call. This is Mike at Smith Heating. What's going on?",
  "cta": {"line1": "One free tip like this every week", "line2": "The Booked Out Brief", "url": "getbookedoutsolutions.com/newsletter"}}

No voice-over (Rickey rejected the free voices; paid voices need his OK), so every word is on screen: the words ARE the
captions, timed for reading (about 3 words a second plus 1.2 s). Nothing fake: no people, no made-up jobs or results.
Safe zone (FIX 1, Nov 29): every text, logo and button box stays inside x 120-900, y 270-1150 on every frame, clear of
the top 14%, the bottom caption area and the Reels/Shorts like/comment buttons on the right. Each beat auto-shrinks to fit,
the long link wraps after the slash if it must, and the render measures every frame and refuses to finish out of bounds.
"""
import json, os, sys, re, html, subprocess, asyncio, tempfile
HERE = os.path.dirname(os.path.abspath(__file__))
CS = os.path.dirname(HERE)
ROOT = os.path.dirname(CS)
sys.path.insert(0, HERE)
import music, cards

W, H, FPS = 1080, 1920, 30
SAFE = dict(x0=120, x1=900, y0=270, y1=1150)   # Reels/Shorts safe zone for every text/logo/button box


def out_of_zone(b, z=SAFE):
    return b['x0'] < z['x0'] - .5 or b['x1'] > z['x1'] + .5 or b['y0'] < z['y0'] - .5 or b['y1'] > z['y1'] + .5


def read_time(text, base=1.4, wps=3.0, lo=2.6, hi=6.5):
    return max(lo, min(hi, base + len(text.split()) / wps))


def timeline(s):
    # optional pace (Nov 29, short Reels 15-30 s): {"base": 1.0, "wps": 3.4, "cta": 3.6}
    pace = s.get('pace') or {}
    pb, pw = pace.get('base'), pace.get('wps')
    def rt(text, base=1.4, wps=3.0, lo=2.6, hi=6.5):
        return read_time(text, pb if pb is not None else base, pw or wps, lo, hi)
    beats, t = [], 0.0
    def add(kind, dur, **kw):
        nonlocal t
        beats.append(dict(kind=kind, t0=round(t, 2), t1=round(t + dur, 2), **kw)); t += dur
    add('hook', max(pace.get('hook', 3.4), rt(s['hook'], 1.8)), text=s['hook'], kicker=s.get('kicker', ''))
    if s.get('problem'): add('problem', rt(s['problem']), text=s['problem'])
    for i, st in enumerate(s['steps'][:3]):
        add('step', rt(st['big'] + ' ' + st.get('small', ''), 1.6), n=i + 1, big=st['big'], small=st.get('small', ''))
    if s.get('example'):   # optional example_label (Dec 2): default TRY SAYING (quoted); any other label shows plain text
        add('example', rt(s['example'], 1.8, 3.2), text=s['example'], label=s.get('example_label', 'TRY SAYING'))
    if s.get('mistake'): add('problem', rt(s['mistake']), text=s['mistake'], label='The common mistake')
    if s.get('comment'):
        c = s['comment']
        add('comment', rt(c['ask'] + ' ' + c.get('answers', ''), 1.4), ask=c['ask'], answers=c.get('answers', ''))
    add('cta', pace.get('cta', 4.6), **s['cta'])
    return beats, t


def q(x): return html.escape(re.sub(r'"([^"]*)"', '“\\1”', x).replace("'", '’'), quote=False)


THEMES = {
 'booked-out': dict(mood='drive', css="""
  body{background:#070B1E;color:#ECEFFB;font-family:'Instrument Sans'}
  .bg{background:linear-gradient(165deg,#111A44 0%,#0A0F26 50%,#05081A 100%)}
  .glowA{background:radial-gradient(circle,rgba(255,178,36,.42) 0%,rgba(255,178,36,0) 68%)}
  .glowB{background:radial-gradient(circle,rgba(53,82,216,.55) 0%,rgba(53,82,216,0) 68%)}
  .grid{background-image:linear-gradient(rgba(255,255,255,.045) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.045) 1px,transparent 1px);background-size:72px 72px}
  .display{font-family:'Bricolage Grotesque';font-weight:800;letter-spacing:-2px;color:#fff}
  .accent{color:#FFB224}.accentbg{background:#FFB224;color:#0A0F26}
  .panel{background:linear-gradient(180deg,rgba(255,255,255,.09),rgba(255,255,255,.03));border:1px solid rgba(255,255,255,.14);box-shadow:0 40px 80px rgba(0,0,0,.4)}
  .muted{color:#A9B2D6}.bar{background:#FFB224}"""),
 'stones-river': dict(mood='calm', css="""
  body{background:#EEE9E3;color:#2C2622;font-family:'Jost'}
  .bg{background:linear-gradient(170deg,#F7F4F0 0%,#EEE9E3 55%,#E3DAD0 100%)}
  .glowA{background:radial-gradient(circle,rgba(154,165,142,.45) 0%,rgba(154,165,142,0) 68%)}
  .glowB{background:radial-gradient(circle,rgba(180,143,135,.35) 0%,rgba(180,143,135,0) 68%)}
  .grid{display:none}
  .display{font-family:'Cormorant Garamond';font-weight:500;letter-spacing:-.5px;color:#2C2622}
  .accent{color:#5E4740}.accentbg{background:#6E7865;color:#FBF8F5}
  .panel{background:rgba(247,244,240,.75);border:1.5px solid rgba(134,102,95,.3)}
  .muted{color:#5B4F46}.bar{background:#86665F}"""),
}

BASE_CSS = """
*{margin:0;padding:0;box-sizing:border-box}html,body{width:1080px;height:1920px;overflow:hidden}
.layer{position:absolute;inset:0}.glow{position:absolute;border-radius:50%;filter:blur(40px)}
.glowA{width:1100px;height:1100px}.glowB{width:1300px;height:1300px}
.beat{position:absolute;left:120px;right:180px;top:420px;bottom:850px;display:flex;flex-direction:column;justify-content:center;opacity:0;--k:1}
/* beat box 420-1070 tall, 120-900 wide: leaves room for the 70 px slide-in and 60 px slide-out inside the 270-1150 safe zone */
.brand{position:absolute;top:286px;left:120px;right:180px;display:flex;align-items:center;gap:18px;font-size:34px;font-weight:600}
.brand svg{width:60px;height:60px;flex:none}.brand .tip{margin-left:auto;font-size:28px;letter-spacing:3px;border:2px solid currentColor;padding:8px 20px;border-radius:999px;opacity:.9}
.kicker{font-size:calc(36px*var(--k));letter-spacing:6px;font-weight:700;margin-bottom:30px}
.hook{font-size:calc(116px*var(--k));line-height:1.02}.hook .w{display:inline-block;margin-right:.22em}
.problem{font-size:calc(70px*var(--k));line-height:1.12}
.label{font-size:calc(34px*var(--k));letter-spacing:5px;font-weight:700;margin-bottom:calc(26px*var(--k));text-transform:uppercase}
.stepnum{width:calc(140px*var(--k));height:calc(140px*var(--k));border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:calc(78px*var(--k));font-weight:800;margin-bottom:calc(40px*var(--k));transform-origin:left center;flex:none}
.stepbig{font-size:calc(96px*var(--k));line-height:1.04}.stepsmall{font-size:calc(48px*var(--k));line-height:1.25;margin-top:calc(30px*var(--k))}
.example{border-radius:36px;padding:calc(52px*var(--k)) calc(48px*var(--k));font-size:calc(56px*var(--k));line-height:1.3}
.example .say{font-size:calc(32px*var(--k));letter-spacing:5px;font-weight:700;margin-bottom:24px;display:block}
.cta{align-items:center;text-align:center}.cta svg{width:calc(150px*var(--k));height:calc(150px*var(--k));margin-bottom:calc(40px*var(--k));flex:none}
.cta .l1{font-size:calc(58px*var(--k));line-height:1.15}.cta .l2{font-size:calc(96px*var(--k));line-height:1.05;margin:calc(24px*var(--k)) 0 calc(36px*var(--k))}
.cta .url{font-size:var(--uf,40px);font-weight:600;padding:20px 32px;border-radius:44px;max-width:100%;line-height:1.2;white-space:nowrap}.cta .url.wrap{white-space:normal}
.answers{display:flex;flex-wrap:wrap;gap:calc(22px*var(--k));margin-top:calc(50px*var(--k))}.ans{font-size:calc(48px*var(--k));font-weight:800;padding:calc(18px*var(--k)) calc(34px*var(--k));border-radius:999px;letter-spacing:1px}
.progress{position:absolute;left:120px;right:180px;top:370px;height:6px;border-radius:3px;background:rgba(127,127,127,.25);overflow:hidden}
.progress i{display:block;height:100%;width:0}
.sweep{position:absolute;top:-20%;width:300px;height:140%;background:linear-gradient(90deg,transparent,rgba(255,255,255,.10),transparent);transform:rotate(18deg)}
.river{position:absolute;left:-100px;width:1280px;bottom:0;height:520px}
"""

JS = r"""
const B = window.BEATS, T = window.TOTAL;
const ease = x => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);
function render(t){
  document.querySelector('.glowA').style.transform = `translate(${520 + 140*Math.sin(t*0.35)}px, ${-200 + 90*Math.cos(t*0.27)}px)`;
  document.querySelector('.glowB').style.transform = `translate(${-520 + 120*Math.cos(t*0.22)}px, ${1100 + 100*Math.sin(t*0.31)}px)`;
  const g = document.querySelector('.grid'); if (g) g.style.backgroundPosition = `${-t*6}px ${-t*10}px`;
  const r = document.querySelector('.river'); if (r) r.style.transform = `translateX(${-60 + 40*Math.sin(t*0.4)}px)`;
  document.querySelector('.progress i').style.width = (100*t/T) + '%';
  const sw = document.querySelector('.sweep'); sw.style.left = (((t % 7) / 7) * 1800 - 500) + 'px';
  B.forEach((b, i) => {
    const el = document.getElementById('b' + i);
    const inP = ease((t - b.t0) / (i === 0 ? 0.2 : 0.55)), outP = ease((t - (b.t1 - 0.4)) / 0.4);
    const last = i === B.length - 1;
    let op = (t < b.t0 || t > b.t1 + (last ? 99 : 0)) ? 0 : inP * (last ? 1 : 1 - outP);
    el.style.opacity = op;
    el.style.transform = `translateY(${(1 - inP) * 70 - (last ? 0 : outP * 60)}px)`;
    el.style.filter = `blur(${(1 - inP) * 10}px)`;
    el.querySelectorAll('.ans').forEach((a, k) => { const p = ease((t - b.t0 - 0.5 - 0.18*k) / 0.35);
      a.style.opacity = p; a.style.transform = `scale(${0.6 + 0.4*p})`; });
    el.querySelectorAll('.w').forEach((w, k) => { const p = ease((t - b.t0 - (i === 0 ? 0.08 : 0.12)*k) / (i === 0 ? 0.3 : 0.45));
      w.style.opacity = p; w.style.transform = `translateY(${(1-p)*50}px)`; });
    const n = el.querySelector('.stepnum'); if (n) { const p = ease((t - b.t0) / 0.35); n.style.transform = `scale(${0.4 + 0.6*p + 0.08*Math.sin(Math.min(1,(t-b.t0)/0.5)*Math.PI)})`; }
    const sm = el.querySelector('.stepsmall'); if (sm) { const p = ease((t - b.t0 - 0.5) / 0.5); sm.style.opacity = p; }
  });
}
window.render = render;
// FIX 1: shrink each beat until it fits its box (nothing ever spills toward the edges or the bottom caption area)
function fit(){
  document.querySelectorAll('.beat').forEach(el => {
    const u = el.querySelector('.url');
    if (u) { let f = 40; u.style.setProperty('--uf', f + 'px');
      const tw = () => { const g = document.createRange(); g.selectNodeContents(u); return g.getBoundingClientRect().width + 64; };  // text + side padding
      while (tw() > el.clientWidth && f > 32) { f -= 1; u.style.setProperty('--uf', f + 'px'); }
      if (tw() > el.clientWidth) { u.classList.add('wrap'); u.innerHTML = u.innerHTML.replace('/', '<br>/'); } }   // last resort: break cleanly before the slash
    let k = 1;
    const over = () => { const r = el.getBoundingClientRect(); let lo = 1e9, hi = -1e9, wd = 0;
      [...el.children].forEach(c => { const b = c.getBoundingClientRect(); lo = Math.min(lo, b.top); hi = Math.max(hi, b.bottom); wd = Math.max(wd, c.scrollWidth - c.clientWidth); });
      return (hi - lo) > el.clientHeight || wd > 1 || el.scrollWidth > el.clientWidth + 1; };
    while (over() && k > 0.62) { k -= 0.02; el.style.setProperty('--k', k.toFixed(2)); }
    el.dataset.k = k.toFixed(2);
  });
}
// every visible text / logo / button box on this frame, in page pixels
function boxes(){
  const out = [];
  const vis = e => { let o = 1; for (let n = e; n && n.nodeType === 1; n = n.parentElement) { const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden') return 0; o *= parseFloat(cs.opacity); } return o; };
  const sel = '.brand, .brand > *, .progress, .beat *';
  document.querySelectorAll(sel).forEach(e => {
    if (e.closest('svg') && e.tagName.toLowerCase() !== 'svg') return;
    const leafText = [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
    const isBox = leafText || e.tagName.toLowerCase() === 'svg' || /\b(url|ans|stepnum|tip|example|progress|answers)\b/.test(e.className.baseVal ?? e.className);
    if (!isBox) return;
    const o = vis(e); if (o < 0.02) return;
    // text boxes use the text's own line boxes, so a wide block with short text is measured by its words
    let rs = [];
    if (leafText && !/\b(url|ans|stepnum|tip|example)\b/.test(e.className)) { const rg = document.createRange(); rg.selectNodeContents(e); rs = [...rg.getClientRects()]; }
    if (!rs.length) rs = [e.getBoundingClientRect()];
    rs.forEach(r => { if (r.width > 0 && r.height > 0) out.push({c: (e.className.baseVal ?? e.className) || e.tagName, x0: r.left, y0: r.top, x1: r.right, y1: r.bottom}); });
  });
  return out;
}
window.fit = fit; window.boxes = boxes;
"""


def build_html(bid, s, beats, total):
    b = cards.brand(bid)
    th = THEMES[bid]
    logo = open(os.path.join(ROOT, b['logo_svg'])).read()
    logo = re.sub(r'<metadata>.*?</metadata>', '', logo, flags=re.S)
    els = []
    for i, bt in enumerate(beats):
        k = bt['kind']
        if k == 'hook':
            words = ''.join(f'<span class="w">{q(w)}</span>' for w in bt['text'].split())
            inner = f'<div class="kicker accent">{q(bt["kicker"])}</div><div class="display hook">{words}</div>'
        elif k == 'problem':
            lab = f'<div class="label accent">{q(bt["label"])}</div>' if bt.get('label') else ''
            inner = f'{lab}<div class="display problem">{q(bt["text"])}</div>'
        elif k == 'step':
            inner = (f'<div class="stepnum accentbg display">{bt["n"]}</div><div class="display stepbig">{q(bt["big"])}</div>'
                     f'<div class="stepsmall muted">{q(bt["small"])}</div>')
        elif k == 'example':
            lab = bt.get('label') or 'TRY SAYING'
            body = f'“{q(bt["text"])}”' if lab == 'TRY SAYING' else q(bt['text'])
            inner = f'<div class="example panel"><span class="say accent">{q(lab)}</span>{body}</div>'
        elif k == 'comment':
            inner = (f'<div class="label accent">Comment below</div><div class="display problem">{q(bt["ask"])}</div>'
                     + (f'<div class="answers">' + ''.join(f'<span class="ans accentbg">{q(a.strip())}</span>' for a in bt['answers'].split('|') if a.strip()) + '</div>' if bt.get('answers') else ''))
        else:
            inner = (f'{logo}<div class="l1 muted">{q(bt["line1"])}</div><div class="display l2">{q(bt["line2"])}</div>'
                     f'<div class="url accentbg">{q(bt["url"])}</div>')
        els.append(f'<div class="beat {"cta" if k == "cta" else ""}" id="b{i}">{inner}</div>')
    tip = f'<span class="tip accent">TIP {int(s["tipno"]):02d}</span>' if s.get('tipno') else ''
    river = cards.RIVER_SVG.replace('class="river"', 'class="river"') if bid == 'stones-river' else ''
    return f"""<!doctype html><html><head><meta charset="utf-8"><style>{cards._font_faces(b)}{BASE_CSS}{th['css']}</style></head>
<body><div class="layer bg"></div><div class="glow glowA"></div><div class="glow glowB"></div><div class="layer grid"></div>{river}
<div class="sweep"></div>
<div class="brand">{logo}<span>{html.escape(b['name'])}</span>{tip}</div><div class="progress"><i class="bar"></i></div>
{''.join(els)}
<script>window.BEATS={json.dumps(beats)};window.TOTAL={total};{JS}</script></body></html>"""


async def _frames(htmlpath, total, ff):
    from playwright.async_api import async_playwright
    async with async_playwright() as pw:
        br = await pw.chromium.launch()
        pg = await br.new_page(viewport={'width': W, 'height': H})
        await pg.goto('file://' + htmlpath)
        await pg.evaluate('document.fonts.ready')
        loaded = await pg.evaluate("[...document.fonts].some(f=>f.status==='loaded')")
        await pg.evaluate('fit()')
        ks = await pg.evaluate("[...document.querySelectorAll('.beat')].map(b => +b.dataset.k)")
        n = int(round(total * FPS))
        ext = dict(x0=W, y0=H, x1=0, y1=0); bad = []
        for i in range(n):
            await pg.evaluate(f'render({i / FPS})')
            if ff: ff.stdin.write(await pg.screenshot(type='jpeg', quality=92))
            for b in await pg.evaluate('boxes()'):
                ext = dict(x0=min(ext['x0'], b['x0']), y0=min(ext['y0'], b['y0']), x1=max(ext['x1'], b['x1']), y1=max(ext['y1'], b['y1']))
                if out_of_zone(b):
                    bad.append(dict(t=round(i / FPS, 2), **{k: (round(v) if isinstance(v, float) else v) for k, v in b.items()}))
        await br.close()
        ext = {k: round(v) for k, v in ext.items()}
        return loaded, n, dict(zone=SAFE, extent=ext, ok=not bad, outside=bad[:20], frames_checked=n, fit_scale=ks)


def render(bid, s, out):
    beats, total = timeline(s)
    total = round(total, 2)
    work = tempfile.mkdtemp(prefix='vid_')
    hp = os.path.join(work, 'v.html'); open(hp, 'w').write(build_html(bid, s, beats, total))
    wav = os.path.join(work, 'm.wav'); music.write(wav, total + 0.2, THEMES[bid]['mood'], seed=int(s.get('tipno') or 1))
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    ff = subprocess.Popen(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', str(FPS), '-c:v', 'mjpeg', '-i', '-',
                           '-i', wav, '-c:v', 'libx264', '-preset', 'medium', '-crf', '21', '-pix_fmt', 'yuv420p',
                           '-c:a', 'aac', '-b:a', '160k', '-shortest', '-movflags', '+faststart', out], stdin=subprocess.PIPE)
    loaded, n, safe = asyncio.run(_frames(hp, total, ff))
    ff.stdin.close(); ff.wait()
    if not safe['ok']:
        raise SystemExit(f"safe zone broken, not publishing: {safe['outside'][:3]}")
    # poster frame for the approval page and thumbnails
    poster = out.replace('.mp4', '.jpg')
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-ss', str(beats[0]['t1'] - 0.6), '-i', out, '-frames:v', '1', '-q:v', '3', poster])
    meta = {'brand': bid, 'seconds': total, 'frames': n, 'fps': FPS, 'w': W, 'h': H, 'fonts_loaded': loaded,
            'captions_burned': True, 'captions_note': 'no voice-over; every word is on screen, timed for reading',
            'ends_with_cta': beats[-1]['kind'] == 'cta', 'cta_url': s['cta']['url'], 'music': f"original, made in code ({THEMES[bid]['mood']})",
            'shows_person_as_real': False, 'ai_person': False, 'target_seconds': s.get('target_seconds', [20, 40]),
            'comment_prompt': (s.get('comment') or {}).get('ask', ''), 'safe_zone': safe, 'beats': beats}
    json.dump(meta, open(out.replace('.mp4', '.meta.json'), 'w'), indent=1)
    return out, meta


def check_layout(bid, s):
    """Measure every frame of a script's layout without encoding a video (used by the tests)."""
    beats, total = timeline(s)
    work = tempfile.mkdtemp(prefix='vidchk_')
    hp = os.path.join(work, 'v.html'); open(hp, 'w').write(build_html(bid, s, beats, round(total, 2)))
    return asyncio.run(_frames(hp, round(total, 2), None))[2]

if __name__ == '__main__':
    o, m = render(sys.argv[1], json.load(open(sys.argv[2])), sys.argv[3])
    print(o, m['seconds'], 's')
