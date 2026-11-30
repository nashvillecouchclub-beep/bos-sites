"""Quality gate tests: bad posts must be caught, good ones must pass. python3 content-system/tests/run_tests.py"""
import os, sys, json
HERE = os.path.dirname(os.path.abspath(__file__)); CS = os.path.dirname(HERE)
sys.path.insert(0, CS)
import gate
gate._net_ok = False   # tests never depend on the network
L = 'https://getbookedoutsolutions.com/free-look'
good_fb = {'brand': 'booked-out', 'platform': 'facebook', 'comment_prompt': 'Did yours pass? Reply PASS or FAIL.',
           'text': 'Open your site on your phone.\n\nDid yours pass? Reply PASS or FAIL.\n\nFree look: ' + L, 'link': L}
cases = [
 ('good facebook post passes', good_fb, True),
 ('two links fail', dict(good_fb, text=good_fb['text'] + ' https://getbookedoutsolutions.com/'), None),   # auto-fix removes one
 ('price is held', dict(good_fb, text='Only $499 a month!\n\n' + good_fb['text']), False),
 ('income claim is held', dict(good_fb, text='We will get you 20 more jobs.\n\n' + good_fb['text']), False),
 ('slop phrase held', dict(good_fb, text='Unlock your potential in the ever-evolving landscape of HVAC.\n\n' + good_fb['text']), False),
 ('missing prompt held', dict(good_fb, comment_prompt=''), False),
 ('x too long held', {'brand': 'booked-out', 'platform': 'x', 'comment_prompt': 'Yes?', 'text': 'word ' * 70 + 'Yes?'}, False),
 ('x with link gets fixed', {'brand': 'booked-out', 'platform': 'x', 'comment_prompt': 'Yes?', 'text': 'Tip. ' + L + ' Yes?'}, True),
 ('instagram needs link in bio (fixed)', {'brand': 'booked-out', 'platform': 'instagram', 'comment_prompt': 'Yes?', 'text': 'Tip.\n\nYes?'}, True),
 ('broken link held', dict(good_fb, link='https://getbookedoutsolutions.com/nope', text=good_fb['text'].replace(L, 'https://getbookedoutsolutions.com/nope')), False),
 ('SR asks for personal story held', {'brand': 'stones-river', 'platform': 'facebook', 'comment_prompt': 'Share your story below?',
   'text': 'Sleep tips.\n\nShare your story below?\n\nhttps://stonesrivertherapy.com/book.html', 'link': 'https://stonesrivertherapy.com/book.html'}, False),
 ('SR crisis topic without 988 gets fixed', {'brand': 'stones-river', 'platform': 'facebook', 'comment_prompt': 'Save this for a hard day.',
   'text': 'Grief comes in waves.\n\nSave this for a hard day.\n\nhttps://stonesrivertherapy.com/book.html', 'link': 'https://stonesrivertherapy.com/book.html'}, True),
 ('SR client story held', {'brand': 'stones-river', 'platform': 'facebook', 'comment_prompt': 'Save this.',
   'text': 'A client of mine once said sleep fixed everything.\n\nSave this.\n\nhttps://stonesrivertherapy.com/book.html', 'link': 'https://stonesrivertherapy.com/book.html'}, False),
 ('testimonial held', dict(good_fb, text='"Best plumber we ever had" - Karen S.\n\n' + good_fb['text']), False),
]
bad = 0
for name, piece, want in cases:
    r = gate.check_and_fix(piece, log=False)
    got = r['ok']
    okk = (got == want) if want is not None else got
    bad += not okk
    print(('ok  ' if okk else 'FAIL') + f' {name}: ok={got} {r["errors"][:2]}')

# ---- video safe zone (FIX 1, Nov 29): no text or button box outside x 120-900, y 270-1150, on any frame
sys.path.insert(0, os.path.join(CS, 'studio'))
import video
def vt(name, okk):
    global bad
    bad += not okk; print(('ok  ' if okk else 'FAIL') + ' ' + name)
vt('zone checker catches a box past x 900 (like/comment buttons)', video.out_of_zone({'x0': 930, 'y0': 1140, 'x1': 998, 'y1': 1281}))
vt('zone checker catches a box past y 1150 (caption area)', video.out_of_zone({'x0': 200, 'y0': 1100, 'x1': 800, 'y1': 1160}))
vt('zone checker catches a box above y 270 (top 14%)', video.out_of_zone({'x0': 200, 'y0': 150, 'x1': 800, 'y1': 214}))
vt('zone checker passes a box inside', not video.out_of_zone({'x0': 120, 'y0': 270, 'x1': 900, 'y1': 1150}))
VD = os.path.join(CS, 'videos', 'booked-out')
stress = {'tipno': 99, 'kicker': 'A VERY LONG KICKER LINE', 'hook': 'This is a much longer hook than any real tip would ever use here',
          'pace': {'base': 1.1, 'wps': 3.3, 'hook': 2.8, 'cta': 3.6}, 'problem': 'A long problem line ' * 6,
          'steps': [{'big': 'A very long step headline that goes on', 'small': 'And a long small line under it that also goes on'}] * 3,
          'example': 'A long example line that people might say out loud on the phone to a customer today ' * 2,
          'comment': {'ask': 'A long comment question that asks people something?', 'answers': 'FIRST ANSWER|SECOND ANSWER|THIRD ANSWER'},
          'cta': {'line1': 'Get one free tip like this every week', 'line2': 'The Booked Out Brief', 'url': 'getbookedoutsolutions.com/newsletter-extra-long-path'}}
for nm, sc in [(f, json.load(open(os.path.join(VD, f)))) for f in ('tip19.json', 'tip22.json', 'tip24.json')] + [('stress script', stress)]:
    r = video.check_layout('booked-out', sc)
    e = r['extent']
    vt(f'video {nm}: every box inside x 120-900, y 270-1150 on all {r["frames_checked"]} frames (measured {e})',
       r['ok'] and e['x0'] >= 120 and e['x1'] <= 900 and e['y0'] >= 270 and e['y1'] <= 1150)
for t in ('19', '22', '24'):
    mp4 = os.path.join(os.path.dirname(CS), 'sites', 'getbookedoutsolutions.com', 'video', 'social', f'tip-{t}.mp4')
    errs = gate._check_video(mp4, 'booked-out')
    vt(f'rendered tip-{t}.mp4 passes the video gate {errs}', not errs)
import tempfile, shutil
tmpd = tempfile.mkdtemp(); fake = os.path.join(tmpd, 'v.mp4')
shutil.copy(os.path.join(os.path.dirname(CS), 'sites', 'getbookedoutsolutions.com', 'video', 'social', 'tip-24.mp4'), fake)
m = json.load(open(os.path.join(os.path.dirname(CS), 'sites', 'getbookedoutsolutions.com', 'video', 'social', 'tip-24.meta.json')))
m['safe_zone'] = dict(m.get('safe_zone') or {}, ok=False, extent={'x0': 120, 'y0': 150, 'x1': 998, 'y1': 1281})
json.dump(m, open(os.path.join(tmpd, 'v.meta.json'), 'w'))
vt('video gate holds a video with a box outside the safe zone', any('safe zone' in x for x in gate._check_video(fake, 'booked-out')))
shutil.rmtree(tmpd)
print('ALL PASS' if not bad else f'{bad} FAILED'); sys.exit(bad)
