#!/usr/bin/env python3
"""B13 (Rickey approved Dec 13 2026): the reusable "Is this priced right?" card, shown from day 30 of service.

One tap: Too high / Fair / Too low, plus an optional short note (max 300 characters).
Answer id: price30. The answers worker (workers/bookedout-answers.js) accepts ONLY those three answers for it,
and stores it like every other card (agg:<token>, ans:<token>:price30, log:...), so the client-pages task's
normal read (agg:<token> or GET /api/client-answer/state?t=<token>) sees it. Answers feed "price by wave" planning.

Rules for the wording:
- About OUR service price only. Never any client, customer or patient information (Stones River is a therapy practice).
- Plain, short, no pressure, no promises. Nothing changes from the tap.
- Free clients get "if you were paying"; a number is shown ONLY when the client's published plan price is passed in.
  Never invent a price: with no published price the card asks without a number.

Use:
    from price_card import price_card, price_card_due, days_in_service
    if price_card_due("2026-11-19", today):             # day 30 or later
        item = price_card(paying=False, monthly_price=None)  # put it in a page spec section, then make_client_page.py
Adding the card to a live client's page goes through the normal client card process (a page PR), not this file.

CLI preview:  python3 tools/price_card.py --start 2026-11-19 --today 2026-12-19 [--paying] [--price 297]
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re

ITEM_ID = "price30"
CHOICES = ["Too high", "Fair", "Too low"]
NOTE_MAX = 300
DAY = 30


def _date(d) -> dt.date:
    if isinstance(d, dt.datetime):
        return d.date()
    if isinstance(d, dt.date):
        return d
    s = str(d).strip()
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
        raise ValueError("date must be YYYY-MM-DD: " + s)
    return dt.date.fromisoformat(s)


def days_in_service(start, today) -> int:
    """Whole days since the service start date (start day = day 0)."""
    return (_date(today) - _date(start)).days


def price_card_due(start, today, already_asked: bool = False) -> bool:
    """True from day 30 of service on (start Nov 19 -> due Dec 19), unless the card was already put on a page."""
    return not already_asked and days_in_service(start, today) >= DAY


def due_date(start) -> dt.date:
    return _date(start) + dt.timedelta(days=DAY)


def _money(p) -> str:
    if p is None or p == "":
        return ""
    s = str(p).strip().lstrip("$").replace(",", "")
    if not re.fullmatch(r"\d+(\.\d{1,2})?", s) or float(s) <= 0:
        raise ValueError("monthly_price must be a positive number from the client's published plan: " + str(p))
    v = float(s)
    return "$" + (f"{v:,.0f}" if v == int(v) else f"{v:,.2f}")


def price_card(paying: bool, monthly_price=None, meta: str = "Your first month · 1 tap") -> dict:
    """The card as a page-spec item for tools/make_client_page.py (kind "price", id price30).

    paying: False for a client on free service (both current clients are free).
    monthly_price: the client's PUBLISHED plan price per month, or None if there isn't one. Never guess it.
    """
    price = _money(monthly_price)
    if paying and price:
        ask = f"You've had your first month with us at {price} a month. For what we did this month, does that feel too high, fair or too low?"
    elif paying:
        ask = "You've had your first month with us. For what we did this month, does what you pay feel too high, fair or too low?"
    elif price:
        ask = f"You've had your first month with us, free. If you were paying {price} a month for a month like this one, would that feel too high, fair or too low?"
    else:
        ask = "You've had your first month with us, free. If you were paying for a month like this one, would our prices feel too high, fair or too low?"
    return {
        "id": ITEM_ID,
        "kind": "price",
        "meta": meta,
        "title": "Is this priced right?",
        "body": [ask, "There's no wrong answer, and nothing changes from your tap. It only helps us set fair prices."],
        "choice": list(CHOICES),
        "note_label": "Want to say more? (optional)",
        "max_note": NOTE_MAX,
    }


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description="preview the day-30 price card")
    ap.add_argument("--start", required=True)
    ap.add_argument("--today", default=dt.date.today().isoformat())
    ap.add_argument("--paying", action="store_true")
    ap.add_argument("--price", default=None, help="the client's published monthly plan price; leave out if none")
    a = ap.parse_args()
    out = {"day": days_in_service(a.start, a.today), "due": price_card_due(a.start, a.today),
           "due_date": due_date(a.start).isoformat(), "card": price_card(a.paying, a.price)}
    print(json.dumps(out, indent=2, ensure_ascii=False))
