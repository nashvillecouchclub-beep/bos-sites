#!/usr/bin/env python3
"""Roll the BOOKED months on the Booked Out Solutions logo art forward, changing ONLY the 12 month labels.

The original art (Nov 14 2026, months Jun '26..May '27) is kept pixel for pixel: ring, calendar, tilt, glow, wordmark.
The 12 tile kinds stay where they are (slots 1-5 X'd = past, 6-8 BOOKED, 9-12 OPEN); only the month names move:
first tile = (month of --date) - 5, BOOKED = the --date month and the next two, past months X'd, the rest open.
Each old label is painted out with its own header colour (inpaint) and the new one is drawn in the site's tile font
(Bricolage Grotesque 800, same as assets/bo-logo.js .bo-m) at the old label's size, angle, tracking and colour.

Settings (one run per month, always from the untouched Nov 14 originals in tools/logo-src/):
  python3 tools/relabel_logo_months.py --date 2027-01-01 \
      --font sites/getbookedoutsolutions.com/assets/fonts/brico-800.woff2 \
      --in tools/logo-src/booked-out-logo-1080.png --out /tmp/booked-out-logo-1080.png [--old-start 2026-06] [--debug dbg.png]
  (same for tools/logo-src/share.png). Then: img/logo.png = the 1080 at 512; img/logo-96.png = at 96;
  booked-out-logo-wide.png = the wide original with the 1080 at 656x656 pasted at x=320; img/share.jpg = share.png, JPEG q82.
  Needs: pillow, numpy, scipy, opencv-python, fonttools, brotli. Works for any date up to May 2027 (after that the
  "2026 - 2027" band would change and the run stops).
--old-start is the first month on the INPUT art (2026-06 for the Nov 14 originals). The year band ("2026 - 2027")
is not redrawn: the run stops if the new 12 months would need a different band.
"""
import argparse, datetime as dt, sys
import numpy as np, cv2
from scipy import ndimage as ndi
from PIL import Image, ImageDraw, ImageFont

MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]


def months_from(y, m, n=12):
    out = []
    for i in range(n):
        k = (m - 1 + i)
        out.append((y + k // 12, k % 12 + 1))
    return out


def labels(start_y, start_m):
    out = []
    for i, (y, m) in enumerate(months_from(start_y, start_m)):
        s = MON[m - 1]
        if i == 0 or m == 1:
            s += " '" + str(y)[2:]
        out.append(s)
    return out, months_from(start_y, start_m)


def find_headers(rgb):
    r, g, b = [rgb[..., i].astype(int) for i in range(3)]
    lum = 0.3 * r + 0.59 * g + 0.11 * b
    m = (lum < 120) & (b >= r) & (b - r > 8)
    lab, _ = ndi.label(m)
    found = []
    for i, sl in enumerate(ndi.find_objects(lab), 1):
        comp = lab[sl] == i
        h, w = comp.shape
        a = comp.sum()
        if a < 80 or w < 15 or not (2.2 < w / h < 8) or a > 0.02 * m.size:
            continue
        found.append(dict(sl=sl, comp=comp, x=sl[1].start, y=sl[0].start, w=w, h=h))
    if found:
        mw = float(np.median([d["w"] for d in found]))
        mh = float(np.median([d["h"] for d in found]))
        found = [d for d in found if 0.6 * mw <= d["w"] <= 1.6 * mw and 0.6 * mh <= d["h"] <= 1.6 * mh]
    if len(found) != 12:
        sys.exit(f"expected 12 month headers, found {len(found)}: stop (art changed?)")
    found.sort(key=lambda d: d["y"] + d["h"] / 2)
    rows = [found[0:4], found[4:8], found[8:12]]
    for row in rows:
        row.sort(key=lambda d: d["x"])
    return [d for row in rows for d in row]


def hull_of(comp):
    pts = np.argwhere(comp)[:, ::-1].astype(np.int32)
    hull = cv2.convexHull(pts)
    m = np.zeros(comp.shape, np.uint8)
    cv2.fillConvexPoly(m, hull, 1)
    return m.astype(bool)


def plane_fill(box, src, mask):
    """fit colour = a + b*x + c*y on the header pixels (src) and paint it into mask."""
    ys, xs = np.nonzero(src)
    A = np.c_[np.ones(len(xs)), xs, ys]
    out = box.astype(float).copy()
    my, mx = np.nonzero(mask)
    B = np.c_[np.ones(len(mx)), mx, my]
    for ch in range(3):
        coef, *_ = np.linalg.lstsq(A, box[ys, xs, ch].astype(float), rcond=None)
        out[my, mx, ch] = B @ coef
    return out.clip(0, 255).round().astype(np.uint8)


def edge_angle(comp):
    h, w = comp.shape
    xs, tops, bots = [], [], []
    for x in range(int(w * 0.15), int(w * 0.85)):
        col = np.where(comp[:, x])[0]
        if len(col):
            xs.append(x); tops.append(col.min()); bots.append(col.max())
    a1 = np.polyfit(xs, tops, 1)[0]
    a2 = np.polyfit(xs, bots, 1)[0]
    return float(np.degrees(np.arctan((a1 + a2) / 2)))


def render_text(text, font_path, px_size, tracking, color, angle, scale=4):
    f = ImageFont.truetype(font_path, px_size * scale)
    adv = [f.getlength(c) for c in text]
    total = sum(adv) + tracking * scale * (len(text) - 1)
    asc = f.getbbox("H")
    H = asc[3] - asc[1]
    W = int(total + 8 * scale)
    img = Image.new("L", (W, H + 8 * scale), 0)
    d = ImageDraw.Draw(img)
    x = 4 * scale
    for c, a in zip(text, adv):
        d.text((x, 4 * scale - asc[1]), c, font=f, fill=255)
        x += a + tracking * scale
    bb = img.getbbox()
    img = img.crop(bb)
    img = img.rotate(-angle, resample=Image.BICUBIC, expand=True)
    img = img.resize((max(1, img.width // scale), max(1, img.height // scale)), Image.LANCZOS)
    return img


def text_metrics(holes, angle):
    """width/height of the label measured along/against the header angle, and its centre (x, y) in box coords."""
    ys, xs = np.nonzero(holes)
    cx, cy = xs.mean(), ys.mean()
    t = np.radians(angle)
    u = (xs - cx) * np.cos(t) + (ys - cy) * np.sin(t)
    v = -(xs - cx) * np.sin(t) + (ys - cy) * np.cos(t)
    return u.max() - u.min() + 1, v.max() - v.min() + 1, cx, cy, u, v


def strong_mask(box, holes, comp, color):
    """text pixels at least half way from the header colour to the text colour (drops the soft fringe)."""
    bg = np.median(box[comp], axis=0)
    full = np.linalg.norm(np.array(color, float) - bg)
    dist = np.linalg.norm(box.astype(float) - bg, axis=2)
    return holes & (dist >= 0.5 * full)


def rendered_wh(font_path, text, size, tracking, k=8):
    """width/height (px, fractional) of the label drawn at k x and measured at the 50% ink threshold."""
    f = ImageFont.truetype(font_path, max(1, int(round(size * k))))
    W = int(sum(f.getlength(c) for c in text) + abs(tracking) * k * len(text) + 20 * k)
    img = Image.new("L", (W, int(size * k * 2)), 0)
    d = ImageDraw.Draw(img)
    x = 4 * k
    for c in text:
        d.text((x, 4 * k), c, font=f, fill=255)
        x += f.getlength(c) + tracking * k
    a = np.array(img) >= 128
    ys, xs = np.nonzero(a)
    return (xs.max() - xs.min() + 1) / k, (ys.max() - ys.min() + 1) / k


def fit_size(font_path, text, cap_px, width_px):
    """font px size and tracking whose rendered label (same 50% threshold) matches the old label's height and width."""
    size = min(np.arange(6, 60, 0.25), key=lambda s: abs(rendered_wh(font_path, "H", s, 0)[1] - cap_px))
    best = (1e9, 0.0)
    for tr in np.arange(-1, 6, 0.1):
        w, _ = rendered_wh(font_path, text, size, tr)
        best = min(best, (abs(w - width_px), tr))
    return size, best[1]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--date", required=True)
    ap.add_argument("--font", required=True)
    ap.add_argument("--in", dest="inp", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--old-start", default="2026-06")
    ap.add_argument("--debug")
    a = ap.parse_args()
    if a.font.endswith(".woff2"):   # the site's own font file: unpack it once to a .ttf next to the output
        from fontTools.ttLib import TTFont
        import os, tempfile
        f = TTFont(a.font)
        f.flavor = None
        ttf = os.path.join(tempfile.gettempdir(), os.path.basename(a.font) + ".ttf")
        f.save(ttf)
        a.font = ttf
    day = dt.date.fromisoformat(a.date)
    oy, om = map(int, a.old_start.split("-"))
    old_lab, old_months = labels(oy, om)
    ny, nm = (day.year, day.month - 5) if day.month > 5 else (day.year - 1, day.month + 7)
    new_lab, new_months = labels(ny, nm)
    band_old = {y for y, _ in old_months}
    band_new = {y for y, _ in new_months}
    if band_old != band_new:
        sys.exit(f"year band would change {sorted(band_old)} -> {sorted(band_new)}: redraw the band too, stop")

    rgb = np.array(Image.open(a.inp).convert("RGB"))
    out = rgb.copy()
    heads = find_headers(rgb)
    meas = []
    for i, hd in enumerate(heads):
        sl, comp = hd["sl"], hd["comp"]
        hull = hull_of(comp)
        holes = hull & ~comp & ndi.binary_erosion(hull, iterations=1)
        lab, n = ndi.label(holes)
        if n:   # drop 1-pixel specks
            hh = hull.shape[0]
            keep = np.zeros_like(holes)
            for j, sl2 in enumerate(ndi.find_objects(lab), 1):
                if (lab[sl2] == j).sum() >= 2:
                    keep |= lab == j
            holes = keep
        hd["hull"] = hull
        ang = edge_angle(comp)
        box = rgb[sl]
        txt = box[holes]
        lumi = txt @ np.array([0.3, 0.59, 0.11])
        core = txt[lumi >= np.percentile(lumi, 70)] if old_lab[i] else txt
        if hd and (box[holes][:, 0].astype(int) - box[holes][:, 2].astype(int)).mean() > 40:   # gold label
            sat = txt[:, 0].astype(int) - txt[:, 2].astype(int)
            core = txt[sat >= np.percentile(sat, 70)]
        color = tuple(int(c) for c in np.median(core, axis=0))
        strong = strong_mask(box, holes, comp, color)
        W, Hh, cx, cy, u, v = text_metrics(strong, ang)
        size, tr = fit_size(a.font, old_lab[i], Hh, W)
        meas.append(dict(i=i, ang=ang, W=W, H=Hh, cx=cx, cy=cy, color=color, size=size, tr=tr, holes=holes))
    kind = lambda i: "past" if i < 5 else ("booked" if i < 8 else "open")
    per = {}
    for m in meas:
        per.setdefault(kind(m["i"]), []).append(m)
    style = {k: (float(np.median([m["size"] for m in v])), float(np.median([m["tr"] / m["size"] for m in v])))
             for k, v in per.items()}
    for m in meas:
        i = m["i"]
        m["size"], tr_em = style[kind(i)]
        hd = heads[i]
        sl = hd["sl"]
        row_tr = tr_em
        # paint out the old label with the header colour (a smooth plane fitted to the header's own pixels)
        box = out[sl].copy()
        it = 2 if hd["h"] >= 20 else 1
        src = hd["comp"] & ~ndi.binary_dilation(m["holes"], iterations=1)
        bgfit = plane_fill(box, src, np.ones(box.shape[:2], bool))
        resid = np.linalg.norm(box.astype(float) - bgfit.astype(float), axis=2)
        inner = ndi.binary_erosion(hd["hull"], iterations=1)
        hh, ww = box.shape[:2]
        yy, xx = np.mgrid[0:hh, 0:ww]
        t = np.radians(m["ang"])
        vv = -(xx - m["cx"]) * np.sin(t) + (yy - m["cy"]) * np.cos(t)
        band = (np.abs(vv) <= m["H"] / 2 + 2.5) & ndi.binary_erosion(hd["hull"], iterations=2)
        mask = (band & inner & (resid > 7)) | m["holes"]
        mask = (ndi.binary_dilation(mask, iterations=it) & band & hd["hull"]) | m["holes"]
        box = np.where(mask[..., None], bgfit, box)
        # draw the new label, same size/tracking/angle/colour, centred where the old one was
        size = m["size"]
        glyph = render_text(new_lab[i], a.font, size, row_tr * size, m["color"], m["ang"])
        ga = np.array(glyph).astype(float) / 255.0
        gh, gw = ga.shape
        ox = int(round(m["cx"] - gw / 2)); oy_ = int(round(m["cy"] - gh / 2))
        big_sl = (slice(sl[0].start + oy_, sl[0].start + oy_ + gh), slice(sl[1].start + ox, sl[1].start + ox + gw))
        out[sl] = box
        region = out[big_sl].astype(float)
        col = np.array(m["color"], float)
        region = region * (1 - ga[..., None]) + col * ga[..., None]
        out[big_sl] = region.round().astype(np.uint8)
        print(f"{old_lab[i]:>8} -> {new_lab[i]:<8} angle {m['ang']:+.1f} cap {m['H']:.1f}px size {size:.2f} "
              f"track {row_tr * size:.2f} colour {m['color']}")
    Image.fromarray(out).save(a.out, optimize=True)
    if a.debug:
        d = cv2.cvtColor(out, cv2.COLOR_RGB2BGR)
        for hd in heads:
            cv2.rectangle(d, (hd["x"], hd["y"]), (hd["x"] + hd["w"], hd["y"] + hd["h"]), (0, 255, 0), 1)
        cv2.imwrite(a.debug, d)


if __name__ == "__main__":
    main()
