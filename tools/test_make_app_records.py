#!/usr/bin/env python3
"""B5 Dec 23: tests for tools/make_app_records.py (starter app records, public-safe). Run: python3 tools/test_make_app_records.py"""
import json, os, sys, tempfile, unittest
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import make_app_records as M  # noqa: E402

FAKE = {"id": "fake-b5-plumbing", "kind": "trade", "business_name": "(FAKE) B5 Plumbing"}


class Build(unittest.TestCase):
    def run_with(self, clients):
        d = tempfile.mkdtemp()
        data = os.path.join(d, 'app.json')
        json.dump({"clients": clients}, open(data, 'w'))
        return M.build(data, os.path.join(d, 'out')), os.path.join(d, 'out')

    def test_builds_business_name_only(self):
        written, out = self.run_with([FAKE])
        self.assertEqual(len(written), 1)
        rec = json.load(open(os.path.join(out, 'fake-b5-plumbing.record.json')))
        self.assertEqual(set(rec), {"id", "kind", "business_name", "help"})
        self.assertEqual(rec["business_name"], "(FAKE) B5 Plumbing")
        self.assertEqual([h["url"] for h in rec["help"]], ["https://getbookedoutsolutions.com/help/app_install/",
                                                          "https://getbookedoutsolutions.com/help/approve_posts/"])
        text = open(os.path.join(out, 'fake-b5-plumbing.record.json')).read()
        for bad in ("@", "email", '"phone', "token", "/app/"):
            self.assertNotIn(bad, text)

    def test_private_fields_refused_and_nothing_written(self):
        for extra in ({"email": "owner@example.com"}, {"phone": "+15555550100"}, {"first_name": "Mike"},
                      {"link": "https://getbookedoutsolutions.com/app/" + "a" * 32 + "/"}, {"price": 497}):
            with self.assertRaises(SystemExit) as cm:
                self.run_with([{**FAKE, **extra}])
            self.assertIn("not allowed", str(cm.exception))

    def test_bad_id_kind_name_refused(self):
        for bad in ({"id": "Fake"}, {"id": "-x"}, {"id": "a" * 62}, {"id": "../x"}, {"id": 5}, {"kind": "plumber"},
                    {"business_name": ""}, {"business_name": "x\ny"}, {"business_name": "<b>x</b>"},
                    {"business_name": "{business}"}, {"business_name": "a@b.com"}, {"business_name": "x" * 161}):
            with self.assertRaises(SystemExit, msg=str(bad)):
                self.run_with([{**FAKE, **bad}])

    def test_duplicate_id_refused(self):
        with self.assertRaises(SystemExit):
            self.run_with([FAKE, dict(FAKE)])

    def test_all_three_kinds(self):
        for k in M.KINDS:
            written, _ = self.run_with([{**FAKE, "kind": k}])
            self.assertEqual(len(written), 1)

    def test_shipped_list_is_empty_and_valid(self):
        data = json.load(open(os.path.join(HERE, '..', 'clients', 'app.json')))
        self.assertEqual(data["clients"], [])
        self.assertIn("never here", data["_about"])

    def test_same_id_rule_as_the_worker(self):
        src = open(os.path.join(HERE, '..', 'workers', 'bookedout-clientapp.js')).read()
        self.assertIn("const CID = /^" + M.CID.pattern + "$/;", src)


if __name__ == '__main__':
    unittest.main()
