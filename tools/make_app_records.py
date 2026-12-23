"""B5 (Dec 23 2026): builds each new paid client's starter Booked Out app record from clients/app.json.

One file per client at clients/app/<id>.record.json. The desk saves it with POST /api/app/desk/record (header x-desk-key),
adding the owner's email from the private roster at save time. The bookedout-clientapp worker then serves the client's
private page at getbookedoutsolutions.com/app/<token>/ (noindex, no-referrer; the token is made by the worker, never here).
Public-safe like clients/start.json: only id, kind and business name. Any other field in clients/app.json (email, phone,
owner name, money, results) is REFUSED, so private data can never reach the repo through this tool.

Usage: python3 tools/make_app_records.py [--data clients/app.json] [--out clients/app]
"""
import argparse
import json
import os
import re
import sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
CID = re.compile(r'[a-z0-9][a-z0-9-]{0,60}')          # same as the worker's client id rule
KINDS = ('trade', 'therapy', 'own')
ALLOWED = {'id', 'kind', 'business_name'}
SITE = 'https://getbookedoutsolutions.com'
# The two guides every client gets in More > How-to (workers/DEPLOY.md, install guide D4).
HELP = [
    {"title": "Put the Booked Out app on your phone", "url": SITE + "/help/app_install/", "kind": "guide"},
    {"title": "How to approve a post", "url": SITE + "/help/approve_posts/", "kind": "guide"},
]


def check(entry):
    """Problems with one clients/app.json entry ([] = fine)."""
    if not isinstance(entry, dict):
        return ['entry is not an object']
    out = []
    extra = sorted(set(entry) - ALLOWED)
    if extra:
        out.append('fields not allowed here (private data stays out of the repo): ' + ', '.join(extra))
    cid = entry.get('id')
    if not isinstance(cid, str) or not CID.fullmatch(cid):
        out.append('id must be lowercase letters, digits and dashes (max 61), starting with a letter or digit')
    if entry.get('kind') not in KINDS:
        out.append('kind must be trade, therapy or own')
    name = entry.get('business_name')
    if not isinstance(name, str) or not name.strip() or len(name) > 160 or re.search(r'[\r\n<>{}@]', name):
        out.append('business_name must be plain text, 1 to 160 characters (no line breaks, <, >, {, } or @)')
    return out


def record(entry):
    """The starter desk record: business name only, the two how-to guides, nothing private."""
    return {"id": entry['id'], "kind": entry['kind'], "business_name": entry['business_name'].strip(), "help": HELP}


def build(data_path, out_dir):
    data = json.load(open(data_path, encoding='utf-8'))
    clients = data.get('clients') if isinstance(data, dict) else None
    if not isinstance(clients, list):
        raise SystemExit('clients/app.json: "clients" must be a list')
    problems, seen = [], set()
    for i, e in enumerate(clients):
        for p in check(e):
            problems.append(f'entry {i + 1}: {p}')
        cid = e.get('id') if isinstance(e, dict) else None
        if cid in seen:
            problems.append(f'entry {i + 1}: id {cid} is listed twice')
        seen.add(cid)
    if problems:
        raise SystemExit('REFUSED, nothing written:\n  ' + '\n  '.join(problems))
    os.makedirs(out_dir, exist_ok=True)
    written = []
    for e in clients:
        p = os.path.join(out_dir, e['id'] + '.record.json')
        with open(p, 'w', encoding='utf-8') as f:
            json.dump(record(e), f, indent=1, ensure_ascii=False)
            f.write('\n')
        written.append(p)
    return written


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--data', default=os.path.join(ROOT, 'clients', 'app.json'))
    ap.add_argument('--out', default=os.path.join(ROOT, 'clients', 'app'))
    a = ap.parse_args(argv)
    for p in build(a.data, a.out):
        print('wrote', os.path.relpath(p, ROOT))
    return 0


if __name__ == '__main__':
    sys.exit(main())
