#!/usr/bin/env python3
"""B13 Dec 13: tests for the day-30 price card builder and helper. Run: python3 tools/test_price_card.py"""
import json, os, re, sys, unittest
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "fixtures"))
from price_card import price_card, price_card_due, days_in_service, due_date, CHOICES  # noqa: E402
from make_client_page import build  # noqa: E402
import build_price30_preview as PREVIEW  # noqa: E402


class Day30(unittest.TestCase):
    def test_days(self):
        self.assertEqual(days_in_service("2026-11-19", "2026-11-19"), 0)
        self.assertEqual(days_in_service("2026-11-19", "2026-12-13"), 24)

    def test_due_from_day_30(self):
        self.assertFalse(price_card_due("2026-11-19", "2026-12-18"))
        self.assertTrue(price_card_due("2026-11-19", "2026-12-19"))
        self.assertTrue(price_card_due("2026-11-19", "2027-01-30"))
        self.assertEqual(due_date("2026-11-19").isoformat(), "2026-12-19")

    def test_not_due_twice_or_before_start(self):
        self.assertFalse(price_card_due("2026-11-19", "2026-12-20", already_asked=True))
        self.assertFalse(price_card_due("2026-12-20", "2026-12-13"))

    def test_bad_date(self):
        with self.assertRaises(ValueError):
            price_card_due("Nov 19", "2026-12-19")


class Card(unittest.TestCase):
    def test_shape(self):
        c = price_card(paying=False)
        self.assertEqual((c["id"], c["kind"], c["choice"], c["max_note"]), ("price30", "price", ["Too high", "Fair", "Too low"], 300))
        self.assertEqual(c["title"], "Is this priced right?")

    def test_free_no_price_has_no_number(self):
        text = " ".join(price_card(paying=False)["body"])
        self.assertIn("free", text)
        self.assertIn("If you were paying", text)
        self.assertNotRegex(text, r"\$|\d")

    def test_free_with_published_price(self):
        text = price_card(paying=False, monthly_price="1,200")["body"][0]
        self.assertIn("If you were paying $1,200 a month", text)

    def test_paying_variants(self):
        self.assertIn("at $99.50 a month", price_card(paying=True, monthly_price=99.5)["body"][0])
        t = price_card(paying=True)["body"][0]
        self.assertIn("what you pay", t)
        self.assertNotIn("$", t)

    def test_bad_price_refused(self):
        for p in ("abc", "0", "-5", "$1.234"):
            with self.assertRaises(ValueError):
                price_card(paying=False, monthly_price=p)

    def test_no_pressure_wording(self):
        for c in (price_card(False), price_card(True, 300), price_card(False, 300)):
            t = " ".join(c["body"]).lower()
            self.assertIn("nothing changes", t)
            for bad in ("guarantee", "discount", "limited", "hurry", "patient", "client of yours"):
                self.assertNotIn(bad, t)


class Render(unittest.TestCase):
    def test_page_and_register(self):
        html, reg = build(PREVIEW.spec())
        self.assertEqual(reg["items"]["price30"], {"title": "Is this priced right?", "choices": CHOICES, "kind": "price", "max_note": 300})
        data = json.loads(re.search(r"var PAGE=(\{.*?\});\n", html).group(1).replace("<\\/", "</"))
        it = data["sections"][0]["items"][0]
        self.assertEqual(it["kind"], "price")
        self.assertIn('it.kind==="price"', html)        # template branch present
        self.assertIn('id="pn-', html)                   # note box
        self.assertIn('maxlength="', html)

    def test_committed_preview_matches_builder(self):
        html, reg = build(PREVIEW.spec())
        with open(os.path.join(HERE, "fixtures", "price30-preview.html"), encoding="utf-8") as f:
            self.assertEqual(f.read(), html, "rebuild: python3 tools/fixtures/build_price30_preview.py")
        with open(os.path.join(HERE, "fixtures", "price30-preview.register.json"), encoding="utf-8") as f:
            self.assertEqual(json.load(f), reg)

    def test_hand_made_price_card_refused(self):
        s = PREVIEW.spec()
        s["sections"][0]["items"][0]["choice"] = ["approved", "Fair"]
        with self.assertRaises(AssertionError):
            build(s)
        s = PREVIEW.spec()
        s["sections"][0]["items"][0].pop("kind")
        with self.assertRaises(AssertionError):
            build(s)

    def test_existing_page_kinds_unchanged(self):
        s = PREVIEW.spec()
        s["sections"][0]["items"] = [{"id": "a", "meta": "m", "title": "A", "body": ["x"]},
                                     {"id": "b", "meta": "m", "title": "B", "body": ["x"], "choice": ["Yes", "No"]}]
        _, reg = build(s)
        self.assertEqual(reg["items"], {"a": {"title": "A"}, "b": {"title": "B", "choices": ["Yes", "No"]}})


if __name__ == "__main__":
    unittest.main(verbosity=2)
