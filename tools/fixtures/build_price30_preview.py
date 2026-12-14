#!/usr/bin/env python3
"""Build the B13 PREVIEW page (fake client, fake token) for the day-30 price card.
Run: python3 tools/fixtures/build_price30_preview.py   -> tools/fixtures/price30-preview.html + .register.json
Preview only: never upload this to KV and never put it in clients/pages/."""
import json, os, sys
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from make_client_page import build  # noqa: E402
from price_card import price_card  # noqa: E402

TOKEN = "7e57" + "0" * 35 + "1"  # fake preview token (40 hex), same family as the clientapp test tokens


def spec():
    return {
        "token": TOKEN, "client": "preview-only", "client_name": "PREVIEW - not a client", "week": "preview",
        "title": "Preview - Is this priced right?", "kick": "PREVIEW - Booked Out Solutions",
        "heading": "One quick question", "signoff": "Rickey, Booked Out Solutions",
        "footer": ["PREVIEW page for the day-30 price card (B13). Not a real client page."],
        "sections": [{"key": "price", "title": "Your first month", "desc": "One tap. Nothing changes from your answer.",
                      "items": [price_card(paying=False, monthly_price=None)]}],
    }


if __name__ == "__main__":
    html, reg = build(spec())
    open(os.path.join(HERE, "price30-preview.html"), "w", encoding="utf-8").write(html)
    json.dump(reg, open(os.path.join(HERE, "price30-preview.register.json"), "w", encoding="utf-8"), ensure_ascii=False)
    print(len(html), "bytes")
