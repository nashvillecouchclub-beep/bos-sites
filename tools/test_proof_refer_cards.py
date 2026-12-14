#!/usr/bin/env python3
"""B11 + B12 Dec 13: tests for the permission cards on the client pages. Run: python3 tools/test_proof_refer_cards.py

B11 proof17 (Sarah and Stones River): may we use your Dec 17 results (real numbers only) as a case page + one-line proof?
B12 refer1 (Sarah ONLY, never Stones River): may we recommend you to Tennessee trade businesses we work with?
"""
import html, json, os, re, sys, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
PAGES = os.path.join(ROOT, "clients", "pages")
sys.path.insert(0, HERE)
from make_client_page import build  # noqa: E402

SARAH = os.path.join(PAGES, "sarah-barre-harrison-2026-12-01")
JAMIE = os.path.join(PAGES, "stones-river-2026-12-14")
BASE = ["approved", "change", "done", "help"]
PROOF = "proof17"
REFER = "refer1"

# Words a permission card must never use: promises, pressure, hype.
BANNED = [r"guarantee", r"promise", r"\bwill get you\b", r"more clients", r"more bookings", r"#1", r"act now",
          r"hurry", r"limited time", r"don'?t miss", r"\bmust\b", r"everyone is", r"last chance", r"only today"]
# Stones River: nothing that reads as a client story, testimonial or therapy outcome. The one allowed mention is the
# sentence that says these are NEVER included.
JAMIE_ALLOWED_NEGATION = "Anything about your clients: no client stories, reviews or testimonials, and no session or booking numbers."
JAMIE_BANNED = [r"client stor", r"testimonial", r"review", r"patient", r"success", r"outcome", r"heal", r"helped",
                r"recover", r"session", r"better relationship", r"saved", r"transform", r"\bcured?\b", r"symptom"]


def read(p):
    return open(p, encoding="utf-8").read()


def text_of(fragment):
    return html.unescape(re.sub(r"<[^>]+>", " ", fragment))


def sarah_card(item):
    s = read(SARAH + ".html")
    m = re.search(r'<article class="card" id="card-%s" data-item="%s">(.*?)</article>' % (item, item), s, re.S)
    return m.group(1) if m else None


def jamie_page():
    s = read(JAMIE + ".html")
    return s, json.loads(re.search(r"var PAGE=(.*?);\n", s).group(1))


def flat(body):
    out = []
    for x in body:
        if isinstance(x, str):
            out.append(x)
        else:
            for v in x.values():
                out.extend(v if isinstance(v, list) else [v])
    return out


def jamie_item(item):
    _, page = jamie_page()
    for s in page["sections"]:
        for it in s["items"]:
            if it["id"] == item:
                return it
    return None


class SarahPage(unittest.TestCase):
    def setUp(self):
        self.html = read(SARAH + ".html")
        self.reg = json.load(open(SARAH + ".register.json", encoding="utf-8"))
        self.items = json.loads(re.search(r"var ITEMS=(\[.*?\]);", self.html).group(1))

    def test_both_cards_on_page_and_register(self):
        for i in (PROOF, REFER):
            self.assertIsNotNone(sarah_card(i), i)
            self.assertIn(i, self.reg["items"])
            self.assertIn(i, self.items)

    def test_ids_unique_and_page_matches_register(self):
        cards = re.findall(r' id="card-([a-z0-9-]+)"', self.html)
        self.assertEqual(len(cards), len(set(cards)), "duplicate card ids")
        self.assertEqual(len(self.items), len(set(self.items)), "duplicate ITEMS ids")
        self.assertEqual(sorted(self.items), sorted(self.reg["items"]))
        self.assertEqual(sorted(cards), sorted(self.reg["items"]))

    def test_progress_count(self):
        self.assertIn("0 of %d answered" % len(self.items), self.html)

    def test_buttons_match_register_choices(self):
        for i, want in ((PROOF, ["Yes, use my business name", "Yes, but no name", "No thanks"]),
                        (REFER, ["Yes, recommend me", "No thanks"])):
            got = [html.unescape(a) for a in re.findall(r'data-item="%s" data-ans="([^"]+)"' % i, sarah_card(i))]
            self.assertEqual(got, want)
            self.assertEqual(self.reg["items"][i]["choices"], want)

    def test_every_button_is_accepted_by_worker(self):
        for item, ans in re.findall(r'data-item="([a-z0-9-]+)" data-ans="([^"]+)"', self.html):
            ans = html.unescape(ans)
            self.assertTrue(ans in BASE or ans in self.reg["items"][item].get("choices", []), (item, ans))

    def test_proof_wording(self):
        t = text_of(sarah_card(PROOF))
        for must in ("Dec 17", "short scorecard of your results so far", "real numbers from that scorecard",
                     "a short page about our work together", "one line that sums it up", "exact page",
                     "change your mind any time", "a photographer in Tennessee"):
            self.assertIn(must, t)
        self.assertIn("Saying no changes nothing", text_of(self.html.split('id="share14"')[1].split("</section>")[0]))

    def test_refer_wording_is_true(self):
        t = text_of(sarah_card(REFER))
        self.assertIn("We're also reaching out to Tennessee trade businesses", t)
        self.assertIn("If one we end up working with asks", t)
        self.assertIn("team photos", t)
        self.assertIn("trucks", t)
        self.assertIn("public business", t)
        self.assertIn("you decide which jobs to take", t)
        self.assertNotRegex(t, r"(?i)we work with (many|lots|dozens|\d+)")  # no made-up client count
        self.assertNotRegex(t, r"(?i)\b(fee|commission|cut)\b")  # nothing said about money we have not decided

    def test_no_banned_words(self):
        for i in (PROOF, REFER):
            t = text_of(sarah_card(i))
            for b in BANNED:
                self.assertNotRegex(t, "(?i)" + b, (i, b))

    def test_confirm_messages(self):
        for a in ("Yes, use my business name", "Yes, but no name", "Yes, recommend me", "No thanks"):
            self.assertIn('a.answer==="%s"?' % a, self.html)


class JamiePage(unittest.TestCase):
    def setUp(self):
        self.html, self.page = jamie_page()
        self.reg = json.load(open(JAMIE + ".register.json", encoding="utf-8"))

    def test_builder_reproduces_page_and_register(self):
        title = re.search(r"<title>(.*?)</title>", self.html).group(1)
        spec = {"token": "f" * 32, "client": self.reg["client"], "client_name": self.reg["client_name"],
                "week": self.reg["week"], "title": title, **self.page}
        h, r = build(spec)
        # Compare the page data, not the template bytes, so a template change (PR #67) does not break this test.
        # Whichever of #67/#68 merges second must rebuild stones-river-2026-12-14.html with tools/make_client_page.py.
        built = json.loads(re.search(r"var PAGE=(.*?);\n", h).group(1))
        self.assertEqual(built, self.page)
        self.assertEqual(r["items"], self.reg["items"])

    def test_proof_card_present_with_choices(self):
        it = jamie_item(PROOF)
        self.assertIsNotNone(it)
        self.assertEqual(it["choice"], ["Yes, use my practice name", "Yes, but no name", "No thanks"])
        self.assertEqual(self.reg["items"][PROOF]["choices"], it["choice"])

    def test_ids_unique(self):
        ids = [it["id"] for s in self.page["sections"] for it in s["items"]]
        self.assertEqual(len(ids), len(set(ids)))

    def test_never_gets_b12(self):
        self.assertIsNone(jamie_item(REFER))
        self.assertNotIn(REFER, self.reg["items"])
        self.assertNotIn(REFER, self.html)
        low = self.html.lower()
        for w in ("trade business", "truck", "recommend you", "photographer"):
            self.assertNotIn(w, low)

    def test_proof_wording_therapy_safe(self):
        it = jamie_item(PROOF)
        t = " ".join([it["title"], it["meta"]] + flat(it["body"]))
        for must in ("Dec 17", "short scorecard of your marketing results so far", "real numbers", "marketing",
                     "a short page about our marketing work together", "one line that sums it up", "exact page",
                     "The names of any referral partners.",
                     "change your mind any time", "Saying no changes nothing", "a counseling practice in Tennessee",
                     JAMIE_ALLOWED_NEGATION, "therapy results. It's only about marketing"):
            self.assertIn(must, t)
        for b in BANNED:
            self.assertNotRegex(t, "(?i)" + b, b)
        rest = t.replace(JAMIE_ALLOWED_NEGATION, " ").replace("Anything that hints at therapy results.", " ")
        for b in JAMIE_BANNED:
            self.assertNotRegex(rest, "(?i)" + b, b)

    def test_footer_counts_the_new_card(self):
        self.assertIn("one question about sharing", self.page["footer"][0])


class CorrectedWording(unittest.TestCase):
    """Check 2 of PR #68: no false "first results" (Sarah had Friday reports Dec 4 and Dec 11), no clinical-sounding
    "case page", and no claim that we already work with trade businesses (we have none yet)."""

    def texts(self):
        _, page = jamie_page()
        it = jamie_item(PROOF)
        return {"sarah-proof17": text_of(sarah_card(PROOF)), "sarah-refer1": text_of(sarah_card(REFER)),
                "jamie-proof17": " ".join([it["title"], it["meta"]] + flat(it["body"])),
                "sarah-page": text_of(read(SARAH + ".html")), "jamie-page": json.dumps(page, ensure_ascii=False)}

    def test_no_first_results(self):
        for k, t in self.texts().items():
            self.assertNotRegex(t, r"(?i)first results", k)

    def test_no_case_page(self):
        for k, t in self.texts().items():
            self.assertNotRegex(t, r"(?i)case page", k)

    def test_no_starting_to_work_with(self):
        for k, t in self.texts().items():
            self.assertNotRegex(t, r"(?i)starting to work with|trade businesses we work with|when one we work with", k)

    def test_report_never_introduced_word_gone(self):
        self.assertNotIn("from your report", self.texts()["sarah-proof17"])


class AcrossPages(unittest.TestCase):
    def test_new_ids_only_on_these_pages(self):
        for f in os.listdir(PAGES):
            if not f.endswith(".register.json"):
                continue
            items = json.load(open(os.path.join(PAGES, f), encoding="utf-8"))["items"]
            base = f[:-len(".register.json")]
            self.assertEqual(PROOF in items, base in (os.path.basename(SARAH), os.path.basename(JAMIE)), f)
            self.assertEqual(REFER in items, base == os.path.basename(SARAH), f)


if __name__ == "__main__":
    unittest.main(verbosity=2)
