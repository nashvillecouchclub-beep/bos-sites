/* Booked Out client app (Dec 2 2026). Vanilla JS, no framework, no outside files.
   Screens are hash routes (#home, #approve/posts, #results/leads ...) so emails can link straight to one (B39).
   Every screen: back arrow + title + business name + "Updated <time>" (B4, B11). Lists split into pages so a
   screen stays about one phone screen tall. Nothing here is made up: a section shows only what the record holds. */
(function () {
  'use strict';
  var boot = JSON.parse(document.getElementById('boot').textContent);
  var T = boot.token, BASE = '/app/' + T + '/', LS = 'bo-app:' + T;
  var D = null, fetchedAt = 0, offline = false, started = false, lastRoute = '';
  var pending = null; // the action inside its 10 s Undo window
  var hold = false;   // keep "Done, we've got it." on screen until the client moves on
  var pageOf = {};    // list page per route
  var showTip = false; // the one-time "put it on your phone" tip (B3): shown in one visit only, never again

  function ls(k, v) { try { if (v === undefined) return localStorage.getItem(LS + ':' + k); localStorage.setItem(LS + ':' + k, v); } catch (e) { return null; } }
  function e(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function num(n) { return Number(n).toLocaleString('en-US'); }
  function money(n) { return '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }); }
  function pd(s) { if (!s) return null; var d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(s + 'T12:00:00') : new Date(s); return isNaN(d) ? null : d; }
  function day(s) { var d = pd(s); return d ? d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : ''; }
  function clock(t) { return new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase(); }
  function daysTo(s) { var d = pd(s); if (!d) return null; var a = new Date(); a.setHours(12, 0, 0, 0); var b = new Date(d); b.setHours(12, 0, 0, 0); return Math.round((b - a) / 864e5); }
  function arr(x) { return Array.isArray(x) ? x : []; }
  function plural(n, one, many) { return n === 1 ? one : many; }

  // ---------- icons (simple inline SVG)
  var P = {
    home: '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>',
    check: '<path d="M4 12l5 5L20 6"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    msg: '<path d="M4 5h16v11H8l-4 4z"/>',
    more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
    back: '<path d="M15 5l-7 7 7 7"/>',
    chev: '<path d="M9 5l7 7-7 7"/>',
    phone: '<path d="M5 4h4l2 5-3 2a11 11 0 0 0 5 5l2-3 5 2v4a2 2 0 0 1-2 2A17 17 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
    cam: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
    list: '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>',
    doc: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
    cal: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    shop: '<path d="M4 9l2-5h12l2 5M4 9v11h16V9M4 9h16"/>',
    star: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>',
    flag: '<path d="M5 21V4h11l-2 4 2 4H5"/>',
    up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    gift: '<rect x="3" y="8" width="18" height="13" rx="1"/><path d="M12 8v13M3 12h18M12 8c-2-4-6-4-6-1s6 1 6 1 6 2 6-1-4-3-6 1"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>',
    card: '<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5V14M12 17h.01"/>',
    dl: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>'
  };
  function ic(n, cls) { return '<svg class="' + (cls || 'ic') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (P[n] || '') + '</svg>'; }

  // ---------- data
  function save() { ls('data', JSON.stringify({ d: D, at: fetchedAt })); }
  try { var c = JSON.parse(ls('data') || 'null'); if (c && c.d) { D = c.d; fetchedAt = c.at; } } catch (x) {}
  function load() {
    return fetch(BASE + 'data.json', { cache: 'no-store', credentials: 'omit' }).then(function (r) {
      if (!r.ok || r.headers.get('x-bo-offline')) throw new Error('offline'); // the service worker gave the saved copy
      return r.json();
    }).then(function (d) {
      if (d && d.offline) throw new Error('offline');
      D = d; fetchedAt = Date.now(); offline = false; save();
    }).catch(function () { offline = true; }).then(function () {
      if (!D) return noData();
      if (!started) start(); else if (!pending && !hold) render();
    });
  }
  function noData() {
    var l = $('#loading');
    l.innerHTML = '<img src="/assets/clientapp/logo.svg" alt="" width="96" height="96"><p class="brand">Booked Out</p><p class="biz">' + e(boot.name) + '</p><p>No signal right now. Please try again in a minute.</p><button class="btn slim" type="button" id="retry">Try again</button>';
    $('#retry').onclick = function () { location.reload(); };
  }
  if ('serviceWorker' in navigator) { try { navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(function () {}); } catch (x) {} }
  // B40 phone notifications: TODO when web push is switched on (subscribe here with the VAPID public key). Email stays the alert.

  function start() {
    started = true;
    if (!ls('tipseen')) { showTip = true; ls('tipseen', '1'); }
    if (ls('mailseen') == null) ls('mailseen', arr(D.correspondence).reduce(function (m, x) { return String(x.date) > m ? String(x.date) : m; }, ''));
    $('#loading').hidden = true;
    $('#app').hidden = false;
    window.addEventListener('hashchange', function () { hold = false; render(); });
    window.addEventListener('resize', function () { paginate(); });
    document.addEventListener('click', onClick);
    document.addEventListener('submit', onSubmit);
    render();
  }

  // ---------- what needs the client (B5)
  function pend(list) { return arr(list).filter(function (x) { return !x.status || x.status === 'new' || x.status === 'ready'; }); }
  function isTrade() { return D.kind !== 'therapy'; }
  function counts() {
    var ap = D.approvals || {};
    var c = {
      posts: pend(ap.posts).length, replies: pend(ap.replies).length,
      specials: arr(ap.specials).filter(function (x) { return x.status === 'ready'; }).length,
      leads: isTrade() ? arr(D.leads).filter(function (l) { return l.status === 'new'; }).length : 0,
      todo: arr(D.todo).filter(function (t) { return !t.done; }).length,
      paper: arr(D.paperwork).filter(function (p) { var n = daysTo(p.due); return n != null && n <= 14 && !p.done; }).length
    };
    var seen = ls('mailseen') || '';
    c.mail = arr(D.correspondence).filter(function (m) { return m.dir === 'out' && String(m.date) > seen; }).length;
    c.approve = c.posts + c.replies + c.specials;
    return c;
  }
  function needs() {
    var c = counts(), n = [];
    if (c.leads) n.push({ n: c.leads, t: plural(c.leads, 'New lead to call', 'New leads to call'), go: '#results/leads' });
    if (c.paper) n.push({ n: c.paper, t: 'Paperwork due soon', go: '#more/paperwork' });
    if (c.replies) n.push({ n: c.replies, t: plural(c.replies, 'Review reply to approve', 'Review replies to approve'), go: '#approve/reviews' });
    if (c.posts) n.push({ n: c.posts, t: plural(c.posts, 'Post to approve', 'Posts to approve'), go: '#approve/posts' });
    if (c.specials) n.push({ n: c.specials, t: plural(c.specials, 'Special to approve', 'Specials to approve'), go: '#approve/specials' });
    if (c.todo) n.push({ n: c.todo, t: plural(c.todo, 'Thing only you can do', 'Things only you can do'), go: '#more/todo' });
    return n.slice(0, 3);
  }
  function hasResults() {
    return !!(D.wins || D.since || D.visits || arr(D.feed).length || arr(D.reports).length || arr(D.coming).length || (isTrade() ? arr(D.leads).length : D.inquiries));
  }
  function showApprove() { var ap = D.approvals || {}; return arr(ap.posts).length || arr(ap.replies).length || arr(ap.specials).length || (isTrade() && arr(D.special_options).length); }

  // ---------- routes
  var R = {};
  function render() {
    if (!D) return;
    var h = (location.hash || '#home').slice(1).replace(/\/+$/, '');
    var parts = h.split('/');
    var key = parts[0] + (parts[1] ? '/' + parts[1] : '');
    var alias = { 'approve/reviews': 'approve/replies', 'results/inquiries': 'results/leads', 'messages/correspondence': 'messages/mail' };
    key = alias[key] || key;
    var fn = R[key] || R[parts[0]] || R.home;
    if (key !== lastRoute) { pending = pending && pending.keep ? pending : null; }
    var s = fn(parts[2] ? decodeURIComponent(parts[2]) : '', parts);
    if (!s) { s = R.home(); key = 'home'; }
    lastRoute = key;
    var tab = key.split('/')[0];
    $('#app').innerHTML = '<div class="shell">' + side(tab) + '<main class="screen" id="screen" data-route="' + e(h || 'home') + '">' + top(s, key) + '<div class="body">' + s.body + '</div>' + foot() + '</main>' + tabs(tab) + '</div>';
    document.title = (s.title === 'Home' ? 'Booked Out' : s.title + ' - Booked Out') + ' - ' + D.name;
    if (key === 'messages/mail') ls('mailseen', arr(D.correspondence).reduce(function (m, x) { return String(x.date) > m ? String(x.date) : m; }, ls('mailseen') || ''));
    paginate();
    var f = $('#screen h1'); if (f && document.activeElement === document.body) { f.setAttribute('tabindex', '-1'); }
    window.scrollTo(0, 0);
    if (s.after) s.after();
  }
  function top(s, key) {
    var upd = fetchedAt ? 'Updated ' + (Date.now() - fetchedAt > 864e5 ? day(new Date(fetchedAt).toISOString()) + ', ' : '') + clock(fetchedAt) : 'Updated just now';
    var off = offline ? ' (no signal, showing your last info)' : '';
    var lead = key === 'home' ? '<img class="logo" src="/assets/clientapp/logo.svg" alt="Booked Out logo" width="44" height="44">'
      : '<button class="back" type="button" data-back="' + e(s.back || '#home') + '" aria-label="Back">' + ic('back') + '</button>';
    return '<header class="top">' + lead + '<div class="ttl">' + (key === 'home' ? '<h1>' + e(D.name) + '</h1>' : '<h1>' + e(s.title) + '</h1>') +
      '<p class="upd' + (offline ? ' off' : '') + '">' + (key === 'home' ? '<span class="brand">Booked Out</span> · ' : '<span class="biz">' + e(D.name) + '</span> · ') + e(upd + off) + '</p></div></header>';
  }
  function foot() { return '<footer class="foot"><a href="mailto:rickey@getbookedoutsolutions.com" aria-label="Questions? Email rickey@getbookedoutsolutions.com">rickey@getbookedoutsolutions.com</a></footer>'; }
  function navItems() {
    var c = counts();
    var items = [['home', 'Home', 'home', 0]];
    if (showApprove()) items.push(['approve', 'Approve', 'check', c.approve]);
    if (hasResults()) items.push(['results', 'Results', 'chart', c.leads]);
    items.push(['messages', 'Messages', 'msg', c.mail]);
    items.push(['more', 'More', 'more', c.todo + c.paper]);
    return items;
  }
  function navHtml(tab) {
    return navItems().map(function (i) {
      return '<a class="tab" href="#' + i[0] + '"' + (tab === i[0] ? ' aria-current="page"' : '') + '>' + ic(i[2]) + '<span>' + i[1] + '</span>' + (i[3] ? '<span class="badge" aria-label="' + i[3] + ' new">' + i[3] + '</span>' : '') + '</a>';
    }).join('');
  }
  function tabs(tab) { return '<nav class="tabs" aria-label="Main">' + navHtml(tab) + '</nav>'; }
  function side(tab) {
    return '<nav class="side" aria-label="Menu"><div class="who"><img src="/assets/clientapp/logo.svg" alt="Booked Out logo" width="56" height="56"><div><p class="brand">Booked Out</p><p class="biz">' + e(D.name) + '</p></div></div>' + navHtml(tab) + foot() + '</nav>';
  }
  function row(go, title, sub, n, icon) {
    return '<a class="row" href="' + go + '">' + (icon ? ic(icon) : '') + '<span class="t">' + e(title) + (sub ? '<small>' + e(sub) + '</small>' : '') + '</span>' + (n ? '<span class="badge">' + n + '</span>' : '') + ic('chev', 'chev') + '</a>';
  }
  function hub(rows) { return '<div class="list grid2">' + rows.filter(Boolean).join('') + '</div>'; }
  function paged(items, label) {
    if (!items.length) return '';
    return '<ul class="list grid2" data-pages="' + (label || 'Newer|Older') + '">' + items.map(function (x) { return '<li>' + x + '</li>'; }).join('') + '</ul><div class="pager" hidden></div>';
  }
  function chg(now, prev, unit) {
    if (typeof now !== 'number' || typeof prev !== 'number') return '';
    var d = now - prev;
    if (d === 0) return '<span class="chg same">Same as last month</span>';
    return '<span class="chg ' + (d > 0 ? 'up' : 'down') + '">' + ic(d > 0 ? 'up' : 'down', 'ic small-ic') + ' ' + (d > 0 ? 'Up ' : 'Down ') + num(Math.abs(d)) + ' from last month</span>';
  }
  function meaning(k, now, prev, w) {
    if (w && w.meaning && w.meaning[k]) return w.meaning[k];
    if (typeof now !== 'number' || typeof prev !== 'number') return '';
    var name = { reviews: 'new reviews', leads: isTrade() ? 'new leads' : 'new inquiries', bookings: 'bookings' }[k] || k;
    return now > prev ? 'More ' + name + ' than last month.' : now < prev ? 'Fewer ' + name + ' than last month.' : 'The same number of ' + name + ' as last month.';
  }

  // HOME (B5)
  R.home = function () {
    var b = '', c = counts();
    var standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    if (!standalone && showTip) {
      b += '<div class="banner tip" id="tip"><a class="t" href="' + BASE + 'install">Put Booked Out on your phone</a><button class="x" type="button" data-notip aria-label="No thanks">&times;</button></div>';
    }
    if (D.vacation) b += '<div class="banner">Vacation mode is on. Posts and promotions are paused.</div>';
    var bill = D.billing;
    if (bill && !bill.free && bill.next_charge_date) { var dd = daysTo(bill.next_charge_date); if (dd != null && dd >= 0 && dd <= 7) b += '<a class="banner gold" href="#more/billing" style="text-decoration:none"><span class="t">' + (bill.next_amount != null ? money(bill.next_amount) + ' charge ' : 'Charge ') + (dd === 0 ? 'today' : e(day(bill.next_charge_date).replace(/^\w+, /, ''))) + '</span>' + ic('chev', 'chev') + '</a>'; }
    var n = needs();
    var left = '<section class="sect"><h2>Needs you</h2>' + (n.length ? '<div class="list">' + n.map(function (x) {
      return '<a class="row need" href="' + x.go + '"><span class="n">' + x.n + '</span><span class="t">' + e(x.t) + '</span>' + ic('chev', 'chev') + '</a>';
    }).join('') + '</div>' : '<div class="card allset">' + ic('check') + '<div><b>You\'re all set</b><p class="muted">Nothing needs you right now.</p></div></div>') + '</section>';
    var w = D.wins;
    if (w) {
      var ks = [['reviews', 'New reviews'], ['leads', isTrade() ? 'New leads' : 'New inquiries'], ['bookings', 'Bookings']].filter(function (k) { return typeof w[k[0]] === 'number'; });
      if (ks.length) left += '<section class="sect"><h2>This Month\'s Wins</h2><a class="wins" href="#results/wins" style="text-decoration:none;color:inherit">' + ks.map(function (k) {
        var p = w.prev && w.prev[k[0]], d = typeof p === 'number' ? w[k[0]] - p : null;
        return '<div class="win"><div class="big">' + num(w[k[0]]) + (d == null || d === 0 ? '' : '<span class="chg ' + (d > 0 ? 'up' : 'down') + '" aria-label="' + (d > 0 ? 'up ' : 'down ') + Math.abs(d) + ' from last month">' + ic(d > 0 ? 'up' : 'down', 'ic') + Math.abs(d) + '</span>') + '</div><div class="lbl">' + k[1] + '</div></div>';
      }).join('') + '</a></section>';
    }
    var t = [];
    if (c.approve) t.push(['#approve', 'Approve', 'check', c.approve]);
    if (isTrade() && arr(D.leads).length) t.push(['#results/leads', 'Leads', 'phone', c.leads]);
    if (!isTrade() && D.inquiries) t.push(['#results/leads', 'Inquiries', 'phone', 0]);
    t.push(['#messages/new', 'Message us', 'msg', 0]);
    t.push(['#more/photos', 'Send photos', 'cam', 0]);
    if (hasResults()) t.push(['#results', 'Results', 'chart', 0]);
    if (c.todo) t.push(['#more/todo', 'Your to-do', 'list', c.todo]);
    if (arr(D.reports).length) t.push(['#results/reports', 'Reports', 'doc', 0]);
    if (arr(D.coming).length) t.push(['#results/coming', 'Coming up', 'cal', 0]);
    t.push(['#more/business', 'My Business', 'shop', 0]);
    t.push(['#messages/priorities', 'Priorities', 'flag', 0]);
    t.push(['#more/refer', 'Refer a friend', 'gift', 0]);
    var right = '<section class="sect"><h2 class="sr">Shortcuts</h2><div class="tiles">' + t.slice(0, 6).map(function (x) {
      return '<a class="tile" href="' + x[0] + '">' + ic(x[2]) + '<span>' + x[1] + '</span>' + (x[3] ? '<span class="badge">' + x[3] + '</span>' : '') + '</a>';
    }).join('') + '</div></section>';
    return { title: 'Home', after: fitHome, body: b + '<div class="cols"><div class="body">' + left + '</div><div class="body">' + right + '</div></div>' };
  };

  // On a small screen with big text, drop the optional banners so Home stays about one screen tall (B4).
  function fitHome() {
    var tall = function () { return document.documentElement.scrollHeight > window.innerHeight * 1.25; };
    ['#tip', '.banner.gold'].forEach(function (sel) { var x = $(sel); if (x && tall()) x.remove(); });
  }

  // APPROVE (B14, B15, B16)
  R.approve = function () {
    var ap = D.approvals || {}, c = counts();
    return { title: 'Approve', body: hub([
      arr(ap.posts).length ? row('#approve/posts', 'Posts', c.posts ? c.posts + ' to approve' : 'All approved', c.posts, 'doc') : '',
      arr(ap.replies).length ? row('#approve/reviews', 'Google review replies', c.replies ? c.replies + ' to approve' : 'All approved', c.replies, 'star') : '',
      (arr(ap.specials).length || (isTrade() && arr(D.special_options).length)) ? row('#approve/specials', 'Run a special', c.specials ? c.specials + ' to approve' : 'Pick what and when', c.specials, 'gift') : ''
    ]) };
  };
  function approveScreen(kind, id, title) {
    var ap = D.approvals || {};
    var list = arr(kind === 'post' ? ap.posts : ap.replies);
    var todo = pend(list);
    var it = id ? list.filter(function (x) { return String(x.id) === id; })[0] : todo[0];
    var back = '#approve';
    if (!it) return { title: title, back: back, body: '<div class="card allset">' + ic('check') + '<div><b>Nothing to approve right now</b><p class="muted">We\'ll show new ones here.</p></div></div>' };
    var idx = todo.indexOf(it);
    var body = '<article class="card post sect">';
    if (kind === 'post') {
      body += '<p class="meta">' + (it.date ? 'Goes out ' + e(day(it.date)) : '') + (todo.length > 1 && idx >= 0 ? ' · ' + (idx + 1) + ' of ' + todo.length : '') + '</p>' + (it.title ? '<h2>' + e(it.title) + '</h2>' : '');
      if (it.video_url && /^https:\/\//.test(it.video_url)) body += '<video src="' + e(it.video_url) + '" controls playsinline preload="metadata"></video>';
      else if (it.image_url && /^https:\/\//.test(it.image_url)) body += '<img src="' + e(it.image_url) + '" alt="The picture for this post">';
      body += '<p>' + e(it.text) + '</p>';
    } else {
      body += '<p class="meta">' + (todo.length > 1 && idx >= 0 ? (idx + 1) + ' of ' + todo.length + ' · ' : '') + 'Google review' + (it.reviewer ? ' from ' + e(it.reviewer) : '') + '</p>';
      if (it.stars) body += '<p class="stars" aria-label="' + it.stars + ' stars">' + new Array(it.stars + 1).join('★') + '</p>';
      body += '<p class="quote">' + e(it.review) + '</p><h3>Our reply</h3><p>' + e(it.reply) + '</p>';
    }
    body += '</article>';
    var k = kind === 'post' ? 'post' : 'reply';
    if (it.status === 'approved') body += '<p class="chip done">Approved</p>';
    else if (it.status === 'change') body += '<p class="chip">Change asked for. We\'re on it.</p>';
    else body += actionBtns('approve_' + k, 'change_' + k, it.id);
    return { title: title, back: back, body: body };
  }
  function actionBtns(okKind, chKind, id) {
    return '<div class="btns" data-box><button class="btn" type="button" data-act="' + okKind + '" data-item="' + e(id) + '">Approve</button>' +
      '<button class="btn ghost" type="button" data-show="ch-' + e(id) + '">Ask for a change</button></div>' +
      '<form class="sect" id="ch-' + e(id) + '" data-kind="' + chKind + '" data-item="' + e(id) + '" hidden><label for="t-' + e(id) + '">What should we change?</label><textarea id="t-' + e(id) + '" name="text" required></textarea><button class="btn" type="submit">Send change</button></form>';
  }
  R['approve/posts'] = function (id) { return approveScreen('post', id, 'Posts to approve'); };
  R['approve/replies'] = function (id) { return approveScreen('reply', id, 'Review replies'); };
  R['approve/specials'] = function (id) {
    var ap = D.approvals || {};
    var ready = arr(ap.specials).filter(function (x) { return x.status === 'ready'; });
    var it = id ? arr(ap.specials).filter(function (x) { return String(x.id) === id; })[0] : ready[0];
    if (it && it.status === 'ready') {
      return { title: 'Your special', back: '#approve', body: '<article class="card sect"><h2>' + e(it.title || it.what) + '</h2>' + (it.when ? '<p class="meta">' + e(it.when) + '</p>' : '') + (it.text ? '<p>' + e(it.text) + '</p>' : '') + '</article>' +
        '<div class="btns" data-box><button class="btn" type="button" data-act="special" data-item="' + e(it.id) + '" data-decision="approve">Approve</button><button class="btn ghost" type="button" data-show="ch-s">Ask for a change</button></div>' +
        '<form class="sect" id="ch-s" data-kind="special" data-item="' + e(it.id) + '" data-decision="change" hidden><label for="ts">What should we change?</label><textarea id="ts" name="text" required></textarea><button class="btn" type="submit">Send change</button></form>' };
    }
    var opts = arr(D.special_options);
    var asked = arr(ap.specials).filter(function (x) { return x.status === 'requested' || x.status === 'building'; });
    var b = '<p>Pick a special and when to run it. We build it, then you approve it here.</p>';
    if (asked.length) b += '<p class="chip">' + asked.length + ' ' + plural(asked.length, 'special', 'specials') + ' being built</p>';
    b += '<form class="sect" data-kind="special"><label for="sw">What special?</label>' +
      (opts.length ? '<select id="sw" name="what" class="sel">' + opts.map(function (o) { return '<option>' + e(o) + '</option>'; }).join('') + '<option value="">Something else (type it below)</option></select>' : '') +
      '<input type="text" id="sw2" name="what2" placeholder="' + (opts.length ? 'Or type your own' : 'Like: $50 off any repair') + '"' + (opts.length ? '' : ' required') + ' aria-label="Your own special">' +
      '<label for="sn">When?</label><input type="text" id="sn" name="when" required placeholder="Like: the first 2 weeks of December">' +
      '<button class="btn" type="submit">Send</button></form>';
    return { title: 'Run a special', back: '#approve', body: b };
  };

  // RESULTS (B17 to B23)
  R.results = function () {
    var c = counts(), leads = arr(D.leads);
    return { title: 'Results', body: hub([
      D.wins ? row('#results/wins', 'This Month\'s Wins', 'Reviews, leads and bookings', 0, 'star') : '',
      D.since ? row('#results/since', 'Since You Joined', 'Where you started and where you are', 0, 'up') : '',
      D.visits ? row('#results/visits', 'Visits and views', 'Website, Google and directories', 0, 'chart') : '',
      arr(D.feed).length ? row('#results/week', 'What we did this week', '', 0, 'list') : '',
      isTrade() && leads.length ? row('#results/leads', 'Leads', c.leads ? c.leads + ' new' : 'Calls, texts and money made', c.leads, 'phone') : '',
      !isTrade() && D.inquiries ? row('#results/leads', 'Inquiries', 'Counts only, never names', 0, 'phone') : '',
      arr(D.reports).length ? row('#results/reports', 'Reports', arr(D.reports).length + ' ' + plural(arr(D.reports).length, 'report', 'reports'), 0, 'doc') : '',
      arr(D.coming).length ? row('#results/coming', 'Coming up', 'Posts and emails going out', 0, 'cal') : ''
    ]) };
  };
  function statCard(label, now, prev, mean) {
    return '<div class="card stat h"><span class="big">' + num(now) + '</span><span class="st"><span class="lbl">' + e(label) + '</span>' + chg(now, prev) + (mean ? '<span class="muted small">' + e(mean) + '</span>' : '') + '</span></div>';
  }
  R['results/wins'] = function () {
    var w = D.wins; if (!w) return null;
    var p = w.prev || {};
    var b = [['reviews', 'New Google reviews'], ['leads', isTrade() ? 'New leads' : 'New inquiries'], ['bookings', 'Bookings']].filter(function (k) { return typeof w[k[0]] === 'number'; })
      .map(function (k) { return statCard(k[1], w[k[0]], p[k[0]], meaning(k[0], w[k[0]], p[k[0]], w)); });
    return { title: 'This Month\'s Wins', back: '#results', body: (w.month ? '<p class="meta">' + e(pd(w.month + '-15').toLocaleDateString('en-US', { month: 'long', year: 'numeric' })) + '</p>' : '') + paged(b, 'Back|Next') };
  };
  R['results/since'] = function () {
    var s = D.since; if (!s) return null;
    var st = s.start || {}, nw = s.now || {}, b = '';
    if (s.start_date) b += '<p class="meta">Since ' + e(day(s.start_date)) + ' (your free report)</p>';
    b += '<div class="grid2 body">';
    if (typeof st.reviews === 'number' && typeof nw.reviews === 'number') b += '<div class="card stat"><span class="lbl">Google reviews</span><span class="vs">' + num(st.reviews) + ic('arrow') + num(nw.reviews) + '</span><span class="muted small">' + (nw.reviews - st.reviews >= 0 ? num(nw.reviews - st.reviews) + ' more reviews since you joined.' : 'Fewer reviews than when you joined.') + '</span></div>';
    if (typeof st.rank === 'number' && typeof nw.rank === 'number') b += '<div class="card stat"><span class="lbl">Google ranking' + (s.rank_term ? ' for "' + e(s.rank_term) + '"' : '') + '</span><span class="vs">#' + st.rank + ic('arrow') + '#' + nw.rank + '</span><span class="muted small">' + (nw.rank < st.rank ? 'Higher on Google than when you started. Lower number is better.' : nw.rank === st.rank ? 'Same spot as when you started.' : 'Lower than when you started. We\'re working on it.') + '</span></div>';
    return { title: 'Since You Joined', back: '#results', body: b + '</div>' };
  };
  R['results/visits'] = function () {
    var v = D.visits; if (!v) return null;
    var b = [['website', 'Website visits'], ['google_views', 'Google profile views'], ['directory_views', 'Directory views'], ['inquiries', 'New inquiries']].filter(function (k) { return v[k[0]] && typeof v[k[0]].now === 'number'; })
      .map(function (k) {
        var n = v[k[0]].now, pv = v[k[0]].prev, nm = k[1].toLowerCase();
        var m = (v.meaning && v.meaning[k[0]]) || (typeof pv !== 'number' ? '' : n > pv ? 'More ' + nm + ' than last month.' : n < pv ? 'Fewer ' + nm + ' than last month.' : 'The same as last month.');
        return statCard(k[1], n, pv, m);
      });
    return { title: 'Visits and views', back: '#results', body: '<p class="meta">This month</p>' + paged(b, 'Back|Next') };
  };
  R['results/week'] = function () {
    return { title: 'What we did', back: '#results', body: paged(arr(D.feed).slice().sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); }).map(function (f) { return '<div class="card"><p class="meta">' + e(day(f.date)) + '</p><p>' + e(f.text) + '</p></div>'; })) };
  };
  R['results/leads'] = function (id) {
    if (!isTrade()) {
      var q = D.inquiries || {};
      return { title: 'Inquiries', back: '#results', body: '<div class="card stat"><span class="lbl">New inquiries this month</span><span class="big">' + num(q.this_month || 0) + '</span>' + chg(q.this_month, q.last_month) + '</div><p class="note">For privacy we never show names or details here. Your inquiries go straight to you, the way you set up.</p>' };
    }
    var leads = arr(D.leads);
    if (id) return leadScreen(leads.filter(function (l) { return String(l.id) === id; })[0]);
    var won = leads.filter(function (l) { return l.status === 'won' && typeof l.amount === 'number'; }).reduce(function (s, l) { return s + l.amount; }, 0);
    var sorted = leads.slice().sort(function (a, b) { return (a.status === 'new' ? 0 : 1) - (b.status === 'new' ? 0 : 1) || String(b.date).localeCompare(String(a.date)); });
    var b = '';
    if (leads.some(function (l) { return l.status === 'won'; })) b += '<div class="card stat"><span class="lbl">Money made from Booked Out leads</span><span class="big-money">' + money(won) + '</span></div>';
    b += paged(sorted.map(function (l) { return row('#results/leads/' + encodeURIComponent(l.id), l.name || 'New lead', day(l.date) + (l.status === 'won' ? ' · Won' + (typeof l.amount === 'number' ? ' ' + money(l.amount) : '') : l.status === 'lost' ? ' · Lost' : ' · New'), 0, 'phone'); }));
    return { title: 'Leads', back: '#results', body: b };
  };
  function leadScreen(l) {
    if (!l) return null;
    var tel = String(l.phone || '').replace(/[^\d+]/g, '');
    var b = '<div class="card sect"><h2>' + e(l.name || 'New lead') + '</h2><p class="meta">' + e(day(l.date)) + (l.status !== 'new' ? ' · ' + (l.status === 'won' ? 'Won' + (typeof l.amount === 'number' ? ' ' + money(l.amount) : '') : 'Lost') : '') + '</p>' + (l.note ? '<p>' + e(l.note) + '</p>' : '') + (l.phone ? '<p>' + e(l.phone) + '</p>' : '') + '</div>';
    b += '<div class="btns">' + (tel ? '<a class="btn" href="tel:' + e(tel) + '">' + ic('phone') + 'Call</a>' : '') + '<div class="btns two">' + (tel ? '<a class="btn ghost" href="sms:' + e(tel) + '">Text</a>' : '') + (l.email ? '<a class="btn ghost" href="mailto:' + e(l.email) + '">Email</a>' : '') + '</div></div>';
    if (l.status === 'new') b += '<div class="btns two"><button class="btn ghost" type="button" data-show="won">Mark won</button><button class="btn ghost" type="button" data-act="lead_lost" data-item="' + e(l.id) + '">Mark lost</button></div>' +
      '<form class="sect" id="won" data-kind="lead_won" data-item="' + e(l.id) + '" hidden><label for="amt">Job amount in dollars</label><input id="amt" name="amount" type="number" inputmode="decimal" min="0" step="any"><button class="btn ghost" type="submit">Save as won</button></form>';
    return { title: 'Lead', back: '#results/leads', body: b };
  }
  R['results/reports'] = function () {
    var r = arr(D.reports).slice().sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); });
    return { title: 'Reports', back: '#results', body: paged(r.map(function (x) { return '<a class="row" href="' + e(/^https:\/\//.test(x.url) ? x.url : '#results/reports') + '" target="_blank" rel="noopener">' + ic('doc') + '<span class="t">' + e(x.title) + '<small>' + e(day(x.date)) + '</small></span>' + ic('chev', 'chev') + '</a>'; })) };
  };
  R['results/coming'] = function () {
    var today = new Date().toISOString().slice(0, 10);
    var r = arr(D.coming).filter(function (x) { return String(x.date) >= today; }).sort(function (a, b) { return String(a.date).localeCompare(String(b.date)); });
    return { title: 'Coming up', back: '#results', body: '<p class="note">Posts and emails going out in your name.</p>' + (r.length ? paged(r.map(function (x) { return '<div class="card"><p class="meta">' + e(day(x.date)) + ' · ' + (x.kind === 'email' ? 'Email' : 'Post') + '</p><p>' + e(x.title) + '</p></div>'; }), 'Sooner|Later') : '<p>Nothing on the calendar yet.</p>') };
  };

  // MESSAGES (B24 to B27)
  R.messages = function () {
    var c = counts();
    return { title: 'Messages', body: hub([
      row('#messages/new', 'Message us', 'We answer within 1 business day', 0, 'msg'),
      arr(D.correspondence).length ? row('#messages/mail', 'Emails', 'Every email between us', c.mail, 'mail') : '',
      row('#messages/priorities', 'Your Priorities', 'What matters most right now', 0, 'flag'),
      row('#messages/rate', 'How Are We Doing?', 'Optional', 0, 'star')
    ]) };
  };
  R['messages/new'] = function () {
    return { title: 'Message us', back: '#messages', body: '<form class="sect" data-kind="message"><label for="m">Your message</label><textarea id="m" name="text" required></textarea><button class="btn" type="submit">Send</button></form><p class="note">We answer within 1 business day. Our answer shows in Emails.</p>' };
  };
  R['messages/mail'] = function (id) {
    var m = arr(D.correspondence).slice().sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); });
    if (id) {
      var x = m.filter(function (y) { return String(y.id) === id; })[0]; if (!x) return null;
      return { title: x.subject || 'Email', back: '#messages/mail', body: '<article class="card mail sect"><p class="meta">' + (x.dir === 'out' ? 'From Booked Out' : 'From you') + ' · ' + e(day(x.date)) + '</p><p class="txt">' + e(x.text) + '</p></article>' };
    }
    return { title: 'Emails', back: '#messages', body: paged(m.map(function (x) { return row('#messages/mail/' + encodeURIComponent(x.id), x.subject || '(no subject)', (x.dir === 'out' ? 'From Booked Out' : 'From you') + ' · ' + day(x.date) + ' · ' + String(x.text || '').slice(0, 60), 0, 'mail'); })) };
  };
  R['messages/priorities'] = function () {
    var p = arr(D.priorities);
    var lbl = { received: 'Received', planned: 'Planned', done: 'Done' };
    return { title: 'Your Priorities', back: '#messages', body: '<form class="sect" data-kind="priority"><label for="pr">Tell us what matters most to your business right now, or anything you\'d like us to add.</label><textarea id="pr" name="text" required></textarea><button class="btn" type="submit">Send</button></form>' +
      paged(p.map(function (x) { return '<div class="card"><p class="meta">' + e(day(x.date)) + ' <span class="chip ' + e(x.status) + '">' + (lbl[x.status] || 'Received') + '</span></p><p>' + e(x.text) + '</p></div>'; })) };
  };
  R['messages/rate'] = function () {
    return { title: 'How Are We Doing?', back: '#messages', body: '<p class="note">Totally optional.</p><form class="sect" data-kind="rating"><fieldset style="border:0;padding:0;margin:0"><legend class="small" style="font-weight:700;margin-bottom:.25rem">Tap a star (optional)</legend><div class="starpick">' +
      [1, 2, 3, 4, 5].map(function (n) { return '<button type="button" data-star="' + n + '" aria-pressed="false" aria-label="' + n + ' ' + plural(n, 'star', 'stars') + '">★</button>'; }).join('') + '</div></fieldset><input type="hidden" name="stars" value=""><label for="rt">Anything we could do better? We read every note.</label><textarea id="rt" name="text"></textarea><button class="btn" type="submit">Send</button></form>' };
  };

  // MORE (B28 to B37)
  R.more = function () {
    var c = counts(), own = D.role === 'owner';
    return { title: 'More', body: hub([
      row('#more/business', 'My Business', '', 0, 'shop'),
      row('#more/photos', 'Snap and send photos', '', 0, 'cam'),
      row('#more/vacation', 'Vacation mode: ' + (D.vacation ? 'on' : 'off'), '', 0, 'sun'),
      arr(D.todo).length ? row('#more/todo', 'Your to-do', '', c.todo, 'list') : '',
      arr(D.paperwork).length ? row('#more/paperwork', 'Paperwork and deadlines', '', c.paper, 'cal') : '',
      own && D.billing ? row('#more/billing', 'Billing', '', 0, 'card') : '',
      arr(D.addons).length ? row('#more/addons', 'Add-ons', '', 0, 'plus') : '',
      row('#more/help', 'How-to help', '', 0, 'help'),
      row('#more/refer', 'Know a Business Owner?', '', 0, 'gift'),
      own ? row('#more/staff', 'Add my office manager', '', 0, 'user') : ''
    ]) };
  };
  var BF = [['hours', 'Hours'], ['services', 'Services'], ['holidays', 'Holiday closures'], ['area', 'Service area']];
  R['more/business'] = function (f) {
    var bz = D.business || {};
    if (f) {
      var fld = BF.filter(function (x) { return x[0] === f; })[0]; if (!fld) return null;
      var cur = (bz.pending && bz.pending[f]) || bz[f] || '';
      return { title: fld[1], back: '#more/business', body: '<form class="sect" data-kind="business_update"><label for="bf">Your ' + fld[1].toLowerCase() + '</label><textarea id="bf" name="' + f + '" required>' + e(cur) + '</textarea><button class="btn" type="submit">Send the change</button></form><p class="note">We update it on Google, your website and the directories.</p>' };
    }
    var st = bz.status === 'sent' ? '<div class="banner">We got your changes' + (bz.sent_at ? ' on ' + e(day(bz.sent_at)) : '') + '. We\'ll update them everywhere.</div>'
      : bz.status === 'done' ? '<div class="banner">' + ic('check') + '<span class="t">Updated everywhere' + (bz.done_at ? ' on ' + e(day(bz.done_at)) : '') + '.</span></div>' : '';
    return { title: 'My Business', back: '#more', body: st + hub(BF.map(function (x) { return row('#more/business/' + x[0], x[1], (bz.pending && bz.pending[x[0]]) || bz[x[0]] || 'Not set yet. Tap to add.', 0); })) };
  };
  var photos = [];
  R['more/photos'] = function () {
    var th = D.kind === 'therapy';
    var b = th ? '<div class="banner">Office and practice photos only, never anything about your own clients.</div>' : '<p>Snap your work, your team or your van. We use them in your posts.</p>';
    b += '<input type="file" id="cam" accept="image/*" capture="environment" hidden><input type="file" id="pick" accept="image/*" multiple hidden>';
    b += '<div class="thumbs" id="thumbs"></div><p class="err" id="perr" hidden></p>';
    b += '<form class="sect" data-kind="photos" id="pform"><div class="btns" id="pbtns"></div><label for="pn">Anything we should know? (optional)</label><input type="text" id="pn" name="text"></form>';
    return { title: th ? 'Office and practice photos' : 'Snap and send photos', back: '#more', body: b, after: photoUi };
  };
  function photoUi() {
    var th = D.kind === 'therapy';
    function draw() {
      $('#thumbs').innerHTML = photos.map(function (p, i) { return '<img src="' + p + '" alt="Photo ' + (i + 1) + '">'; }).join('');
      $('#pbtns').innerHTML = photos.length
        ? '<button class="btn" type="submit">Send ' + photos.length + ' ' + plural(photos.length, 'photo', 'photos') + '</button>' + (photos.length < 5 ? '<button class="btn ghost" type="button" id="padd">Add another</button>' : '')
        : '<button class="btn" type="button" id="ptake">' + ic('cam') + (th ? 'Take an office photo' : 'Take a photo') + '</button><button class="btn ghost" type="button" id="pchoose">Choose from my photos</button>';
      var t = $('#ptake'), c = $('#pchoose'), a = $('#padd');
      if (t) t.onclick = function () { $('#cam').click(); };
      if (c) c.onclick = function () { $('#pick').click(); };
      if (a) a.onclick = function () { $('#pick').click(); };
    }
    function add(files) {
      var list = Array.prototype.slice.call(files || []).slice(0, 5 - photos.length);
      Promise.all(list.map(shrink)).then(function (urls) { photos = photos.concat(urls.filter(Boolean)).slice(0, 5); draw(); });
    }
    $('#cam').onchange = function () { add(this.files); this.value = ''; };
    $('#pick').onchange = function () { add(this.files); this.value = ''; };
    draw();
  }
  // Makes each photo smaller before sending (long side 1800 px, JPEG), so it is well under 4 MB.
  function shrink(file) {
    return new Promise(function (res) {
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        var s = Math.min(1, 1800 / Math.max(img.width, img.height)), c = document.createElement('canvas');
        c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
        res(c.toDataURL('image/jpeg', 0.82));
      };
      img.onerror = function () { URL.revokeObjectURL(url); res(null); };
      img.src = url;
    });
  }
  R['more/vacation'] = function () {
    var on = !!D.vacation;
    return { title: 'Vacation mode', back: '#more', body: '<div class="card switch"><span class="dot' + (on ? ' on' : '') + '"></span>Vacation mode is ' + (on ? 'on' : 'off') + '</div><p>' + (on ? 'Your posts and promotions are paused. Turn it off when you\'re back.' : 'Going away or too busy? This pauses your posts and promotions until you turn it off.') + '</p>' +
      '<button class="btn" type="button" data-act="vacation" data-on="' + (on ? '0' : '1') + '">' + (on ? 'Turn off vacation mode' : 'Turn on vacation mode') + '</button>' };
  };
  R['more/todo'] = function () {
    var t = arr(D.todo), done = t.filter(function (x) { return x.done; }).length, open = t.filter(function (x) { return !x.done; });
    var pct = t.length ? Math.round(done / t.length * 100) : 100;
    return { title: 'Your to-do', back: '#more', body: '<p><b>' + done + ' of ' + t.length + ' done</b></p><div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pct + '"><i style="width:' + pct + '%"></i></div><p class="note">Only things you alone can do. We handle the rest.</p>' +
      (open.length ? paged(open.map(function (x) { return '<div class="card sect"><p>' + e(x.text) + '</p><button class="btn ghost" type="button" data-act="todo_done" data-item="' + e(x.id) + '">I did this</button></div>'; })) : '<div class="card allset">' + ic('check') + '<b>All done. Thank you!</b></div>') };
  };
  R['more/paperwork'] = function () {
    var p = arr(D.paperwork).slice().sort(function (a, b) { return String(a.due).localeCompare(String(b.due)); });
    return { title: 'Paperwork and deadlines', back: '#more', body: paged(p.map(function (x) {
      var n = daysTo(x.due), when = n == null ? '' : n > 1 ? 'in ' + n + ' days' : n === 1 ? 'tomorrow' : n === 0 ? 'today' : Math.abs(n) + ' ' + plural(Math.abs(n), 'day', 'days') + ' late';
      return '<div class="card"><p><b>' + e(x.title) + '</b></p><p class="' + (n != null && n <= 7 ? 'err' : 'meta') + '">Due ' + e(day(x.due)) + (when ? ', ' + when : '') + '</p>' + (x.note ? '<p class="note">' + e(x.note) + '</p>' : '') + '</div>';
    }), 'Sooner|Later') };
  };
  R['more/billing'] = function (sub) {
    var b = D.billing; if (!b || D.role !== 'owner') return null;
    if (sub === 'past') return { title: 'Past charges', back: '#more/billing', body: paged(arr(b.past).slice().sort(function (x, y) { return String(y.date).localeCompare(String(x.date)); }).map(function (p) {
      return '<div class="card"><p><b>' + (p.amount != null ? money(p.amount) : '') + '</b> · ' + e(day(p.date)) + '</p>' + (p.receipt_url ? '<a href="' + e(p.receipt_url) + '" target="_blank" rel="noopener">See receipt</a>' : '') + '</div>'; })) };
    if (sub === 'change') return { title: 'Pause or cancel', back: '#more/billing', body: '<p>Tell us what you\'d like. Rickey will reach out within 1 business day. Nothing changes until you hear from us.</p><form class="sect" data-kind="pause_request" id="pc"><label for="pcn">Anything we should know? (optional)</label><textarea id="pcn" name="text"></textarea><button class="btn" type="submit">Ask to pause</button><button class="btn ghost" type="button" data-cancel>Ask to cancel</button></form>' };
    var body = '<div class="card sect"><p class="meta">Your package</p><h2>' + e(b.package || 'Booked Out') + '</h2>';
    if (b.free) body += '<p><b>No charge</b>' + (b.free_until ? ' until ' + e(day(b.free_until)) : '') + '</p>';
    else {
      if (b.price != null) body += '<p>' + money(b.price) + ' a month</p>';
      if (b.next_charge_date) body += '<p>Next charge: <b>' + (b.next_amount != null ? money(b.next_amount) + ' on ' : '') + e(day(b.next_charge_date)) + '</b></p><p class="note">Charged to the card on file.</p>';
      if (b.paid_ahead_months) body += '<p>Paid ahead: ' + b.paid_ahead_months + ' ' + plural(b.paid_ahead_months, 'month', 'months') + ' left</p>';
    }
    body += '</div>';
    var dd = b.next_charge_date && !b.free ? daysTo(b.next_charge_date) : null;
    if (dd != null && dd >= 0 && dd <= 7) body = '<div class="banner gold">Your next charge is ' + (dd === 0 ? 'today' : 'in ' + dd + ' ' + plural(dd, 'day', 'days')) + '.</div>' + body;
    body += '<div class="list grid2">' + (arr(b.past).length ? row('#more/billing/past', 'Past charges and receipts', '', 0, 'doc') : '') +
      (b.square_link ? '<a class="row" href="' + e(b.square_link) + '" target="_blank" rel="noopener">' + ic('card') + '<span class="t">Change my card</span>' + ic('chev', 'chev') + '</a>' : '') +
      row('#more/billing/change', 'Pause or cancel', '', 0, 'help') + '</div>';
    return { title: 'Billing', back: '#more', body: body };
  };
  R['more/addons'] = function () {
    return { title: 'Add-ons', back: '#more', body: paged(arr(D.addons).map(function (a) {
      return '<div class="card sect"><h2>' + e(a.title) + '</h2>' + (a.text ? '<p>' + e(a.text) + '</p>' : '') + (a.interested ? '<p class="chip done">We\'ll be in touch</p>' : '<button class="btn ghost" type="button" data-act="addon_interest" data-item="' + e(a.id) + '">I\'m interested</button>') + '</div>';
    })) };
  };
  R['more/help'] = function () {
    var standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    var items = arr(D.help).filter(function (h) { return /^https:\/\//.test(h.url); }).map(function (h) {
      return '<a class="row" href="' + e(h.url) + '" target="_blank" rel="noopener">' + ic(h.kind === 'video' ? 'cam' : 'doc') + '<span class="t">' + e(h.title) + '<small>' + (h.kind === 'video' ? 'Video' : 'Guide') + '</small></span>' + ic('chev', 'chev') + '</a>';
    });
    if (!standalone) items.unshift('<a class="row" href="' + BASE + 'install">' + ic('dl') + '<span class="t">Put the app on your phone<small>No app store download needed</small></span>' + ic('chev', 'chev') + '</a>');
    return { title: 'How-to help', back: '#more', body: items.length ? paged(items) : '<p>Guides are on the way.</p>' };
  };
  R['more/refer'] = function () {
    return { title: 'Know a Business Owner?', back: '#more', body: '<p>Know someone who could use more jobs? Send us their name. We\'ll reach out kindly.</p><form class="sect" data-kind="referral"><label for="rn">Owner\'s name</label><input id="rn" name="name" type="text" required autocomplete="off"><label for="re">Their email or phone</label><input id="re" name="contact" type="text" required autocomplete="off"><button class="btn" type="submit">Send</button></form>' };
  };
  R['more/staff'] = function () {
    if (D.role !== 'owner') return null;
    var s = D.staff;
    if (s) return { title: 'Office manager', back: '#more', body: '<div class="card sect"><p><b>' + e(s.name) + '</b> has their own link. They can\'t see billing.</p><p class="linkbox">' + e(s.link) + '</p><button class="btn ghost" type="button" data-copy="' + e(s.link) + '">Copy their link</button></div><button class="btn" type="button" data-act="staff_link_off">Turn off their link</button>' };
    return { title: 'Add my office manager', back: '#more', body: '<p>Give one staff member their own private link. They can approve posts and send us messages, but they can\'t see billing. You can turn it off anytime.</p><form class="sect" data-kind="staff_link_add"><label for="sn2">Their name</label><input id="sn2" name="name" type="text" required autocomplete="off"><button class="btn" type="submit">Make their link</button></form>' };
  };

  // ---------- lists that split into pages (B4)
  function paginate() {
    $$('[data-pages]').forEach(function (list) {
      var items = Array.prototype.slice.call(list.children), pager = list.nextElementSibling;
      items.forEach(function (i) { i.hidden = false; });
      var key = location.hash + '|' + items.length;
      var bar = document.querySelector('.tabs'), barH = bar && getComputedStyle(bar).display !== 'none' ? bar.offsetHeight : 0;
      var listTop = list.getBoundingClientRect().top + window.scrollY;
      var after = document.documentElement.scrollHeight - (list.getBoundingClientRect().bottom + window.scrollY);
      var avail = Math.max(window.innerHeight * 0.35, window.innerHeight - listTop - Math.max(after, 0) - barH - 72);
      var page = 0, start = null;
      items.forEach(function (it, i) {
        var t = it.offsetTop, b = t + it.offsetHeight;
        if (start == null) start = t;
        if (i > 0 && b - start > avail && t > start) { page++; start = t; }
        it.dataset.pg = page;
      });
      var pages = page + 1, cur = Math.min(pageOf[key] || 0, page);
      items.forEach(function (it) { it.hidden = Number(it.dataset.pg) !== cur; });
      if (pages < 2) { pager.hidden = true; return; }
      var lb = (list.getAttribute('data-pages') || 'Newer|Older').split('|');
      pager.hidden = false;
      pager.innerHTML = '<button class="btn ghost" type="button" data-pg="-1"' + (cur === 0 ? ' disabled' : '') + '>' + lb[0] + '</button><span>' + (cur + 1) + ' of ' + pages + '</span><button class="btn ghost" type="button" data-pg="1"' + (cur === page ? ' disabled' : '') + '>' + lb[1] + '</button>';
      pager.onclick = function (ev) { var bt = ev.target.closest('[data-pg]'); if (!bt || bt.disabled) return; pageOf[key] = cur + Number(bt.getAttribute('data-pg')); paginate(); window.scrollTo(0, 0); };
    });
  }

  // ---------- taps
  function onClick(ev) {
    if (ev.target.closest('[data-notip]')) { showTip = false; var tp = $('#tip'); if (tp) tp.remove(); return; }
    var t = ev.target.closest('[data-back],[data-show],[data-act],[data-star],[data-copy],[data-undo],[data-cancel],[data-home]');
    if (!t) return;
    if (t.hasAttribute('data-back')) { location.hash = t.getAttribute('data-back'); return; }
    if (t.hasAttribute('data-home')) { pending = null; hold = false; location.hash = t.getAttribute('data-home') || '#home'; render(); return; }
    if (t.hasAttribute('data-show')) { var f = document.getElementById(t.getAttribute('data-show')); if (f) { f.hidden = false; var box = t.closest('[data-box]'); if (box) box.hidden = true; var ta = f.querySelector('textarea,input'); if (ta) ta.focus(); } return; }
    if (t.hasAttribute('data-star')) { var n = t.getAttribute('data-star'), form = t.closest('form'), inp = form.querySelector('[name=stars]'); var same = inp.value === n; inp.value = same ? '' : n; $$('[data-star]', form).forEach(function (b) { b.setAttribute('aria-pressed', !same && Number(b.getAttribute('data-star')) <= Number(n) ? 'true' : 'false'); }); return; }
    if (t.hasAttribute('data-copy')) { var v = t.getAttribute('data-copy'); (navigator.clipboard ? navigator.clipboard.writeText(v) : Promise.reject()).then(function () { t.textContent = 'Copied'; }, function () { prompt('Copy this link:', v); }); return; }
    if (t.hasAttribute('data-undo')) { doUndo(); return; }
    if (t.hasAttribute('data-cancel')) { var fm = t.closest('form'); send('cancel_request', { text: fm.querySelector('textarea').value }); return; }
    if (t.hasAttribute('data-act')) {
      var k = t.getAttribute('data-act'), d = {};
      if (t.hasAttribute('data-item')) d.item = t.getAttribute('data-item');
      if (t.hasAttribute('data-decision')) d.decision = t.getAttribute('data-decision');
      if (k === 'vacation') d.on = t.getAttribute('data-on') === '1';
      if (k === 'staff_link_off' && !confirm('Turn off their link? It stops working right away.')) return;
      send(k, d);
    }
  }
  function onSubmit(ev) {
    var f = ev.target.closest('form[data-kind]'); if (!f) return;
    ev.preventDefault();
    var k = f.getAttribute('data-kind'), d = {}, fd = new FormData(f);
    fd.forEach(function (v, key) { d[key] = typeof v === 'string' ? v.trim() : v; });
    if (f.hasAttribute('data-item')) d.item = f.getAttribute('data-item');
    if (f.hasAttribute('data-decision')) d.decision = f.getAttribute('data-decision');
    if (k === 'special' && !d.item) { d.what = d.what2 || d.what; delete d.what2; if (!d.what) return err(f, 'Please pick or type a special.'); }
    if (k === 'rating') { d.stars = d.stars ? Number(d.stars) : null; if (!d.stars && !d.text) return err(f, 'Tap a star or type a note first.'); }
    if (k === 'referral') { var c = d.contact || ''; delete d.contact; if (/@/.test(c)) d.email = c; else d.phone = c; }
    if (k === 'photos') { d.photos = photos.slice(); if (!d.photos.length) return; }
    send(k, d);
  }
  function err(f, m) { var p = f.querySelector('.err') || f.appendChild(Object.assign(document.createElement('p'), { className: 'err' })); p.textContent = m; }

  // ---------- send, 10 s Undo, then "Done, we've got it." (B10)
  function send(kind, data) {
    var box = $('#screen .body');
    $$('button', box).forEach(function (b) { b.disabled = true; });
    fetch('/api/app/action', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: T, kind: kind, data: data }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (x) {
        if (!x.ok || !x.j.ok) throw new Error((x.j && x.j.error) || 'error');
        if (kind === 'photos') photos = [];
        pending = { id: x.j.id, kind: kind, left: Math.round((x.j.undo_ms || 10000) / 1000), staff: x.j.staff_link || '' };
        showPending();
      })
      .catch(function (e2) {
        $$('button', box).forEach(function (b) { b.disabled = false; });
        var m = /signal|fetch|network/i.test(String(e2.message)) || !navigator.onLine ? 'No signal. Please try again in a minute.' : 'That didn\'t go through: ' + e2.message + '. Please try again.';
        var p = $('#screen .body > .err') || box.insertBefore(Object.assign(document.createElement('p'), { className: 'err' }), box.firstChild); p.textContent = m;
      });
  }
  var timer = null;
  function showPending() {
    var box = $('#screen .body');
    box.innerHTML = '<div class="card done-box" role="status" aria-live="polite">' + ic('check') + '<p class="big">Sent</p><p id="cd">You can undo this for ' + pending.left + ' seconds.</p><button class="btn" type="button" data-undo>Undo</button></div>';
    clearInterval(timer);
    timer = setInterval(function () {
      if (!pending) { clearInterval(timer); return; }
      pending.left--;
      var cd = $('#cd');
      if (pending.left > 0) { if (cd) cd.textContent = 'You can undo this for ' + pending.left + ' ' + plural(pending.left, 'second', 'seconds') + '.'; return; }
      clearInterval(timer);
      var staff = pending.staff;
      pending = null; hold = true;
      var b2 = $('#screen .body');
      if (b2) b2.innerHTML = '<div class="card done-box" role="status" aria-live="polite">' + ic('check') + '<p class="big">Done, we\'ve got it.</p>' +
        (staff ? '<p>Their private link:</p><p class="linkbox">' + e(staff) + '</p><button class="btn ghost" type="button" data-copy="' + e(staff) + '">Copy their link</button>' : '') +
        '<button class="btn" type="button" data-home="#home">Back to Home</button></div>';
      load();
    }, 1000);
  }
  function doUndo() {
    if (!pending) return;
    var id = pending.id;
    clearInterval(timer);
    fetch('/api/app/undo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: T, id: id }) })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        pending = null; hold = true;
        var b = $('#screen .body');
        b.innerHTML = '<div class="card done-box" role="status">' + (j.ok ? '<p class="big">Undone</p><p>Nothing was sent.</p>' : '<p class="big">Too late to undo</p><p>No problem. Send us a message and we\'ll fix it.</p>') + '<button class="btn" type="button" data-home="#home">Back to Home</button></div>';
        load();
      })
      .catch(function () { var cd = $('#cd'); if (cd) cd.textContent = 'No signal. Undo didn\'t go through.'; });
  }

  // ---------- go: show the saved copy at once (weak signal), then fetch the newest
  if (D) start();
  load();
  setInterval(function () { if (!pending && document.visibilityState === 'visible') load(); }, 5 * 60 * 1000);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible' && Date.now() - fetchedAt > 60000 && !pending) load(); });
})();
