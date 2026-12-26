/* Booked Out client app (Dec 2 2026, checker fixes). Vanilla JS, no framework, no outside files, works under a strict CSP
   (no inline script, no inline style attributes).
   Screens are hash routes (#home, #approve/posts, #results/leads ...) so emails can link straight to one (B39).
   Every screen: back arrow + title + business name + "Updated <time>" (B4, B11). Lists split into pages only when they
   don't fit one screen. Nothing here is made up: a section shows only what the record holds.
   Every value from the server goes through e() (text) or int()/num()/money() (numbers) before it reaches the page. */
(function () {
  'use strict';
  var boot = JSON.parse(document.getElementById('boot').textContent);
  var T = String(boot.token || ''), BASE = '/app/' + T + '/', LS = 'bo-app:' + T;
  var D = null, fetchedAt = 0, offline = false, started = false, lastRoute = '';
  var pending = null; // the action inside its 10 s Undo window
  var hold = false;   // keep "Done, we've got it." on screen until the client moves on
  var pageOf = {};    // list page per route
  var showTip = false; // the one-time "put it on your phone" tip (B3)
  var TIP = "Your Booked Out app for your phone and computer: see everything we're doing for your business in one tap. No app store download needed.";
  var OOPS = 'Something went wrong on our side. Please try again, or email rickey@getbookedoutsolutions.com.';

  function ls(k, v) { try { if (v === undefined) return localStorage.getItem(LS + ':' + k); localStorage.setItem(LS + ':' + k, v); } catch (x) { return null; } }
  function e(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function isNum(x) { return typeof x === 'number' && isFinite(x); }
  function int(x, lo, hi) { var n = Math.round(Number(x)); if (!isFinite(n)) n = lo; return Math.max(lo, Math.min(hi, n)); }
  function num(n) { n = Number(n); return isFinite(n) ? n.toLocaleString('en-US') : ''; }
  function money(n) { n = Number(n); if (!isFinite(n)) return ''; return '$' + n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }); }
  function pd(s) { if (!s) return null; var d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(s + 'T12:00:00') : new Date(s); return isNaN(d) ? null : d; }
  function day(s) { var d = pd(s); return d ? d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : ''; }
  function clock(t) { return new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase(); }
  function daysTo(s) { var d = pd(s); if (!d) return null; var a = new Date(); a.setHours(12, 0, 0, 0); var b = new Date(d); b.setHours(12, 0, 0, 0); return Math.round((b - a) / 864e5); }
  function arr(x) { return Array.isArray(x) ? x : []; }
  function plural(n, one, many) { return n === 1 ? one : many; }
  function phoneFmt(p) { var d = String(p || '').replace(/\D/g, ''); if (d.length === 11 && d[0] === '1') d = d.slice(1); return d.length === 10 ? '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6) : String(p || ''); }
  function safeUrl(u) { return /^https:\/\//.test(String(u || '')) ? String(u) : ''; }
  function isTherapy() { return D.kind === 'therapy'; }
  function isTrade() { return !isTherapy(); }

  // ---------- icons (simple inline SVG, fixed markup)
  var P = {
    home: '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>', check: '<path d="M4 12l5 5L20 6"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>', msg: '<path d="M4 5h16v11H8l-4 4z"/>',
    more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
    back: '<path d="M15 5l-7 7 7 7"/>', chev: '<path d="M9 5l7 7-7 7"/>',
    phone: '<path d="M5 4h4l2 5-3 2a11 11 0 0 0 5 5l2-3 5 2v4a2 2 0 0 1-2 2A17 17 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
    cam: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
    list: '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>', doc: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
    cal: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>', shop: '<path d="M4 9l2-5h12l2 5M4 9v11h16V9M4 9h16"/>',
    star: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>', flag: '<path d="M5 21V4h11l-2 4 2 4H5"/>',
    up: '<path d="M12 19V5M6 11l6-6 6 6"/>', down: '<path d="M12 5v14M6 13l6 6 6-6"/>', arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    gift: '<rect x="3" y="8" width="18" height="13" rx="1"/><path d="M12 8v13M3 12h18M12 8c-2-4-6-4-6-1s6 1 6 1 6 2 6-1-4-3-6 1"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>', card: '<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5V14M12 17h.01"/>',
    dl: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>', plus: '<path d="M12 5v14M5 12h14"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>'
  };
  function ic(n, cls) { return '<svg class="' + (cls || 'ic') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (P[n] || '') + '</svg>'; }

  // ---------- data
  function save() { ls('data', JSON.stringify({ d: D, at: fetchedAt })); }
  try { var c0 = JSON.parse(ls('data') || 'null'); if (c0 && c0.d) { D = c0.d; fetchedAt = c0.at; } } catch (x) {}
  function load() {
    return fetch(BASE + 'data.json', { cache: 'no-store', credentials: 'omit' }).then(function (r) {
      if (!r.ok || r.headers.get('x-bo-offline')) throw new Error('offline'); // the service worker gave the saved copy
      return r.json();
    }).then(function (d) {
      if (!d || d.offline) throw new Error('offline');
      D = d; fetchedAt = Date.now(); offline = false; save();
    }).catch(function () { offline = true; }).then(function () {
      if (!D) return noData();
      if (!started) start(); else if (!pending && !hold) render(); else if (hold) refreshNav();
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
    showTip = !ls('tipseen');
    if (ls('mailseen') == null) ls('mailseen', newestMail());
    $('#loading').hidden = true;
    $('#app').hidden = false;
    window.addEventListener('hashchange', function () { hold = false; render(); });
    window.addEventListener('resize', function () { tightTabs(); });
    document.addEventListener('click', onClick);
    document.addEventListener('submit', onSubmit);
    render();
  }
  function newestMail() { return arr(D.correspondence).reduce(function (m, x) { return String(x.date) > m ? String(x.date) : m; }, ''); }

  // ---------- what needs the client (B5)
  function pend(list) { return arr(list).filter(function (x) { return !x.status || x.status === 'new' || x.status === 'ready'; }); }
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
    if (key !== lastRoute) pending = null;
    var s = fn(parts[2] ? decodeURIComponent(parts[2]) : '', parts);
    if (!s) { s = R.home(); key = 'home'; h = 'home'; }
    lastRoute = key;
    var tab = key.split('/')[0];
    $('#app').innerHTML = '<div class="shell">' + side(tab) + '<main class="screen" id="screen" data-route="' + e(h || 'home') + '">' + top(s, key) + '<div class="body">' + s.body + '</div>' + foot() + '</main>' + tabs(tab) + '</div>';
    document.title = (s.title === 'Home' ? 'Booked Out' : s.title + ' - Booked Out') + ' - ' + D.name;
    if (key === 'messages/mail') ls('mailseen', newestMail());
    $$('[data-pct]').forEach(function (x) { x.style.width = int(x.getAttribute('data-pct'), 0, 100) + '%'; });
    window.scrollTo(0, 0);
    tightTabs();
    if (s.after) s.after();
  }
  function updatedText() {
    var t = D.updated ? Date.parse(D.updated) : fetchedAt;
    if (!isFinite(t) || !t) t = fetchedAt || Date.now();
    var today = new Date().toDateString() === new Date(t).toDateString();
    return 'Updated ' + (today ? '' : day(new Date(t).toISOString()) + ', ') + clock(t) + (offline ? ' (no signal, showing your last info)' : '');
  }
  function top(s, key) {
    var lead = key === 'home' ? '<img class="logo" src="/assets/clientapp/logo.svg" alt="Booked Out logo" width="44" height="44">'
      : '<button class="back" type="button" data-back="' + e(s.back || '#home') + '" aria-label="Back">' + ic('back') + '</button>';
    return '<header class="top">' + lead + '<div class="ttl"><h1>' + e(key === 'home' ? D.name : s.title) + '</h1>' +
      '<p class="upd' + (offline ? ' off' : '') + '">' + (key === 'home' ? '<span class="brand">Booked Out</span> · ' : '<span class="biz">' + e(D.name) + '</span> · ') + e(updatedText()) + '</p></div></header>';
  }
  function foot() { return '<footer class="foot"><a href="mailto:rickey@getbookedoutsolutions.com" aria-label="Questions? Email rickey@getbookedoutsolutions.com">rickey@<wbr>getbookedoutsolutions.com</a></footer>'; }
  function navItems() {
    var c = counts();
    var items = [['home', 'Home', 'home', 0]];
    if (showApprove()) items.push(['approve', 'Approve', 'check', c.approve]);
    if (hasResults()) items.push(['results', 'Results', 'chart', c.leads]);
    items.push(['messages', 'Messages', 'msg', c.mail]);
    items.push(['more', 'More', 'more', c.todo + c.paper]);
    return items;
  }
  function badge(n) { n = int(n, 0, 999); return n ? '<span class="badge" aria-label="' + n + ' new">' + (n > 99 ? '99+' : n) + '</span>' : ''; }
  function navHtml(tab) {
    return navItems().map(function (i) {
      return '<a class="tab" href="#' + i[0] + '"' + (tab === i[0] ? ' aria-current="page"' : '') + '>' + ic(i[2]) + '<span class="tl">' + i[1] + '</span>' + badge(i[3]) + '</a>';
    }).join('');
  }
  // New counts on the bottom bar / menu without touching the screen the client is reading.
  function refreshNav() {
    var tab = (lastRoute || 'home').split('/')[0];
    var t = $('.tabs'), sd = $('.side');
    if (t) t.innerHTML = navHtml(tab);
    if (sd) { var w = $('.side .who'), f = $('.side .foot'); sd.innerHTML = navHtml(tab); if (w) sd.insertBefore(w, sd.firstChild); if (f) sd.appendChild(f); }
    tightTabs();
  }
  function tabs(tab) { return '<nav class="tabs" aria-label="Main">' + navHtml(tab) + '</nav>'; }
  // At very big text, labels that would touch get the narrow style (still 16px or more).
  function tightTabs() {
    var bar = $('.tabs'); if (!bar) return;
    bar.classList.remove('tight');
    var over = $$('.tab .tl', bar).some(function (l) { return l.scrollWidth > l.parentNode.clientWidth - 2; });
    if (over) bar.classList.add('tight');
  }
  function side(tab) {
    return '<nav class="side" aria-label="Menu"><div class="who"><img src="/assets/clientapp/logo.svg" alt="Booked Out logo" width="56" height="56"><div><p class="brand">Booked Out</p><p class="biz">' + e(D.name) + '</p></div></div>' + navHtml(tab) + foot() + '</nav>';
  }
  function row(go, title, sub, n, icon) {
    return '<a class="row" href="' + e(go) + '">' + (icon ? ic(icon) : '') + '<span class="t">' + e(title) + (sub ? '<small>' + e(sub) + '</small>' : '') + '</span>' + badge(n) + ic('chev', 'chev') + '</a>';
  }
  function hub(rows) { return '<div class="list grid2">' + rows.filter(Boolean).join('') + '</div>'; }
  // Every item is on the screen (no Next/Older pages); a long screen simply scrolls.
  function paged(items) {
    if (!items.length) return '';
    return '<ul class="list grid2">' + items.map(function (x) { return '<li>' + x + '</li>'; }).join('') + '</ul>';
  }
  function chg(now, prev) {
    if (!isNum(now) || !isNum(prev)) return '';
    var d = now - prev;
    return '<span class="chg ' + (d > 0 ? 'up' : d < 0 ? 'down' : 'same') + '">' + (d ? ic(d > 0 ? 'up' : 'down') + ' ' + (d > 0 ? 'Up ' : 'Down ') + num(Math.abs(d)) + ' · ' : 'Same · ') + 'last month ' + num(prev) + '</span>';
  }
  // A concrete "what this means" line from the numbers (or the desk's own line when the record has one).
  var SAY = {
    reviews: ['more Google reviews than last month. Reviews help you show up higher on Google.', 'fewer new reviews than last month. A quick ask after each job helps.', 'The same number of new reviews as last month.'],
    leads: ['more people asked you for a job than last month.', 'fewer people asked for a job than last month. We\'re watching it.', 'The same number of job requests as last month.'],
    inquiries: ['more people reached out to your practice than last month.', 'fewer people reached out than last month. We\'re watching it.', 'The same number of people reached out as last month.'],
    bookings: ['more booked jobs than last month.', 'fewer booked jobs than last month.', 'The same number of booked jobs as last month.'],
    website: ['more visits to your website than last month.', 'fewer website visits than last month.', 'The same number of website visits as last month.'],
    google_views: ['more people saw your Google profile than last month.', 'fewer people saw your Google profile than last month.', 'The same number of people saw your Google profile as last month.'],
    directory_views: ['more people saw you on online directories than last month.', 'fewer directory views than last month.', 'The same number of directory views as last month.']
  };
  function meaning(k, now, prev, w) {
    if (w && w.meaning && w.meaning[k]) return String(w.meaning[k]);
    if (!isNum(now) || !isNum(prev)) return '';
    var key = k === 'leads' && isTherapy() ? 'inquiries' : k, t = SAY[key]; if (!t) return '';
    var d = now - prev;
    return d === 0 ? t[2] : num(Math.abs(d)) + ' ' + t[d > 0 ? 0 : 1];
  }
  function noIdentity() { return isTherapy() ? '<p class="note">Please don\'t include your clients\' names or health details.</p>' : ''; }

  // HOME (B5)
  R.home = function () {
    var b = '', c = counts();
    var standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    if (!standalone && showTip) {
      b += '<div class="banner tip" id="tip"><a class="t plain" href="' + BASE + 'install" aria-label="' + e(TIP) + ' How">Booked Out on your phone, no app store needed. <span class="how">How</span></a><button class="x" type="button" data-notip aria-label="No thanks">&times;</button></div>';
    }
    if (D.vacation) b += '<div class="banner">Vacation mode is on. Posts and promotions are paused.</div>';
    var bill = D.billing;
    if (bill && !bill.free && bill.next_charge_date) {
      var dd = daysTo(bill.next_charge_date);
      if (dd != null && dd >= 0 && dd <= 7) b += '<a class="banner gold plain" href="#more/billing"><span class="t">' + (isNum(bill.next_amount) ? e(money(bill.next_amount)) + ' charge ' : 'Charge ') + (dd === 0 ? 'today' : e(day(bill.next_charge_date).replace(/^\w+, /, ''))) + '</span>' + ic('chev', 'chev') + '</a>';
    }
    var n = needs();
    var left = '<section class="sect"><h2>Needs you</h2>' + (n.length ? '<div class="list">' + n.map(function (x) {
      return '<a class="row need" href="' + x.go + '"><span class="n">' + int(x.n, 0, 999) + '</span><span class="t">' + e(x.t) + '</span>' + ic('chev', 'chev') + '</a>';
    }).join('') + '</div>' : '<div class="card allset">' + ic('check') + '<div><b>You\'re all set</b><p class="muted">Nothing needs you right now.</p></div></div>') + '</section>';
    var w = D.wins;
    if (w) {
      var ks = [['reviews', 'New reviews'], ['leads', isTrade() ? 'New leads' : 'New inquiries'], ['bookings', 'Bookings']].filter(function (k) { return isNum(w[k[0]]); });
      if (ks.length) left += '<section class="sect"><h2>This Month\'s Wins</h2><a class="wins plain" href="#results/wins">' + ks.map(function (k) {
        var p = w.prev && w.prev[k[0]], d = isNum(p) ? w[k[0]] - p : null;
        return '<div class="win"><div class="big">' + e(num(w[k[0]])) + (d == null || d === 0 ? '' : '<span class="chg ' + (d > 0 ? 'up' : 'down') + '" aria-label="' + (d > 0 ? 'up ' : 'down ') + e(num(Math.abs(d))) + ' from last month">' + ic(d > 0 ? 'up' : 'down') + e(num(Math.abs(d))) + '</span>') + '</div><div class="lbl">' + k[1] + '</div></div>';
      }).join('') + '</a></section>';
    }
    var t = [];
    if (c.approve) t.push(['#approve', 'Approve', 'check', c.approve]);
    if (isTrade() && arr(D.leads).length) t.push(['#results/leads', 'Leads', 'phone', c.leads]);
    if (isTherapy() && D.inquiries) t.push(['#results/leads', 'Inquiries', 'phone', 0]);
    t.push(['#messages/new', 'Message us', 'msg', 0]);
    t.push(['#more/business', 'My Business', 'shop', 0]);
    t.push(['#more/photos', isTherapy() ? 'Office photos' : 'Send photos', 'cam', 0]);
    if (hasResults()) t.push(['#results', 'Results', 'chart', 0]);
    if (c.todo) t.push(['#more/todo', 'Your to-do', 'list', c.todo]);
    if (arr(D.reports).length) t.push(['#results/reports', 'Reports', 'doc', 0]);
    t.push(['#messages/priorities', 'Priorities', 'flag', 0]);
    t.push(['#more/refer', 'Refer a friend', 'gift', 0]);
    var right = '<section class="sect"><h2 class="sr">Shortcuts</h2><div class="tiles">' + t.slice(0, 6).map(function (x) {
      return '<a class="tile" href="' + x[0] + '">' + ic(x[2]) + '<span>' + x[1] + '</span>' + badge(x[3]) + '</a>';
    }).join('') + '</div></section>';
    return { title: 'Home', after: fitHome, body: b + '<div class="cols"><div class="body">' + left + '</div><div class="body">' + right + '</div></div>' };
  };
  // On a small screen with big text, drop the optional banners so Home stays about one screen tall (B4).
  // The tip counts as seen only when it really stayed on screen; otherwise it tries again next visit.
  function fitHome() {
    var tall = function () { return document.documentElement.scrollHeight > window.innerHeight * 1.25; };
    ['.banner.gold', '#tip'].forEach(function (sel) { var x = $(sel); if (x && tall()) x.remove(); });
    if ($('#tip')) ls('tipseen', '1');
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
    var todo = pend(list), done = list.filter(function (x) { return todo.indexOf(x) < 0; });
    if (id) { var f = list.filter(function (x) { return String(x.id) === id; })[0]; if (f) { todo = [f].concat(todo.filter(function (x) { return x !== f; })); done = done.filter(function (x) { return x !== f; }); } }
    if (!list.length) return { title: title, back: '#approve', body: '<div class="card allset">' + ic('check') + '<div><b>Nothing to approve right now</b><p class="muted">We\'ll show new ones here.</p></div></div>' };
    var k = kind === 'post' ? 'post' : 'reply';
    var cards = todo.concat(done).map(function (it, i) {
      var body = '<article class="card post sect">';
      if (kind === 'post') {
        body += '<p class="meta">' + (it.date ? 'Goes out ' + e(day(it.date)) : 'Post') + '</p>' + (it.title ? '<h2>' + e(it.title) + '</h2>' : '');
        if (safeUrl(it.video_url)) body += '<video src="' + e(it.video_url) + '" controls playsinline preload="metadata"></video>';
        else if (safeUrl(it.image_url)) body += '<img src="' + e(it.image_url) + '" alt="The picture for this post">';
        body += '<p>' + e(it.text) + '</p>';
      } else {
        var stars = int(it.stars, 0, 5);
        body += '<p class="meta">Google review' + (it.reviewer ? ' from ' + e(it.reviewer) : '') + '</p>';
        if (stars) body += '<p class="stars" aria-label="' + stars + ' ' + plural(stars, 'star', 'stars') + '">' + new Array(stars + 1).join('★') + '</p>';
        body += '<p class="quote">' + e(it.review) + '</p><h3>Our reply</h3><p>' + e(it.reply) + '</p>';
      }
      if (it.status === 'approved') body += '<p class="chip done">Approved</p>';
      else if (it.status === 'change') body += '<p class="chip">Change asked for. We\'re on it.</p>';
      else body += actionBtns('approve_' + k, 'change_' + k, it.id, i === 0);
      return body + '</article>';
    });
    var head = todo.length ? '<p class="note">' + todo.length + ' waiting for you' + (todo.length > 1 ? '. Scroll to see them all.' : '.') + '</p>' : '';
    return { title: title, back: '#approve', body: head + '<div class="list grid2">' + cards.join('') + '</div>' };
  }
  function actionBtns(okKind, chKind, id, main) {
    var i = e(id);
    return '<div class="btns" data-box><button class="btn' + (main === false ? ' ghost' : '') + '" type="button" data-act="' + okKind + '" data-item="' + i + '">Approve</button>' +
      '<button class="btn ghost" type="button" data-show="ch-' + i + '">Ask for a change</button></div>' +
      '<form class="sect" id="ch-' + i + '" data-kind="' + chKind + '" data-item="' + i + '" hidden><label for="t-' + i + '">What should we change?</label><textarea id="t-' + i + '" name="text" required></textarea><button class="btn" type="submit">Send change</button></form>';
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
    var asked = arr(ap.specials).filter(function (x) { return x.status === 'requested' || x.status === 'building'; }).length;
    var b = '<p>Pick a special and when to run it. We build it, then you approve it here.</p>';
    if (asked) b += '<p class="chip">' + asked + ' ' + plural(asked, 'special', 'specials') + ' being built</p>';
    b += '<form class="sect" data-kind="special"><label for="sw">What special?</label>' +
      (opts.length ? '<select id="sw" name="what" class="sel">' + opts.map(function (o) { return '<option>' + e(o) + '</option>'; }).join('') + '<option value="">Something else (type it below)</option></select>' : '') +
      '<input type="text" id="sw2" name="what2" placeholder="' + (opts.length ? 'Or type your own' : 'Like: $50 off any repair') + '"' + (opts.length ? '' : ' required') + ' aria-label="Your own special">' +
      '<label for="sn">When?</label><input type="text" id="sn" name="when" required placeholder="Like: the first 2 weeks of December">' +
      '<button class="btn" type="submit">Send</button></form>';
    return { title: 'Run a special', back: '#approve', body: b };
  };

  // RESULTS (B17 to B23)
  R.results = function () {
    var c = counts(), leads = arr(D.leads), reps = arr(D.reports).filter(function (x) { return safeUrl(x.url); }).sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); }), nr = reps.length;
    // every report, newest first, opens in one tap from here
    var reports = reps.map(function (x, i) { return '<a class="row' + (i === 0 ? ' latest' : '') + '" href="' + e(x.url) + '" target="_blank" rel="noopener">' + ic('doc') + '<span class="t">' + (i === 0 ? 'Latest report: ' : 'Report: ') + e(x.title) + '<small>' + e(day(x.date)) + ' · tap to open</small></span>' + ic('chev', 'chev') + '</a>'; });
    return { title: 'Results', body: hub(reports.concat([
      D.wins ? row('#results/wins', 'This Month\'s Wins', 'Reviews, leads and bookings', 0, 'star') : '',
      D.since ? row('#results/since', 'Since You Joined', 'Where you started and where you are', 0, 'up') : '',
      D.visits ? row('#results/visits', 'Visits and views', 'Website, Google and directories', 0, 'chart') : '',
      arr(D.feed).length ? row('#results/week', 'What we did this week', '', 0, 'list') : '',
      isTrade() && leads.length ? row('#results/leads', 'Leads', c.leads ? c.leads + ' new' : 'Calls, texts and money made', c.leads, 'phone') : '',
      isTherapy() && D.inquiries ? row('#results/leads', 'Inquiries', 'Counts only, never names', 0, 'phone') : '',
      arr(D.coming).length ? row('#results/coming', 'Coming up', 'Posts and emails going out', 0, 'cal') : ''
    ])) };
  };
  function statCard(label, now, prev, mean) {
    return '<div class="card stat h"><span class="big">' + e(num(now)) + '</span><span class="st"><span class="lbl">' + e(label) + '</span>' + chg(now, prev) + (mean ? '<span class="muted">' + e(mean) + '</span>' : '') + '</span></div>';
  }
  R['results/wins'] = function () {
    var w = D.wins; if (!w) return null;
    var p = w.prev || {};
    var b = [['reviews', 'New Google reviews'], ['leads', isTrade() ? 'New leads' : 'New inquiries'], ['bookings', 'Bookings']].filter(function (k) { return isNum(w[k[0]]); })
      .map(function (k) { return statCard(k[1], w[k[0]], p[k[0]], meaning(k[0], w[k[0]], p[k[0]], w)); });
    var mo = w.month && pd(String(w.month) + '-15');
    return { title: 'This Month\'s Wins', back: '#results', body: (mo ? '<p class="meta">' + e(mo.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })) + '</p>' : '') + paged(b) };
  };
  R['results/since'] = function () {
    var s = D.since; if (!s) return null;
    var st = s.start || {}, nw = s.now || {}, b = '';
    if (s.start_date) b += '<p class="meta">Since ' + e(day(s.start_date)) + ' (your free report)</p>';
    b += '<div class="grid2 body">';
    if (isNum(st.reviews) && isNum(nw.reviews)) b += '<div class="card stat"><span class="lbl">Google reviews</span><span class="vs">' + e(num(st.reviews)) + ic('arrow') + e(num(nw.reviews)) + '</span><span class="muted">' + (nw.reviews - st.reviews >= 0 ? e(num(nw.reviews - st.reviews)) + ' more reviews since you joined.' : 'Fewer reviews than when you joined.') + '</span></div>';
    if (isNum(st.rank) && isNum(nw.rank)) b += '<div class="card stat"><span class="lbl">Google ranking' + (s.rank_term ? ' for "' + e(s.rank_term) + '"' : '') + '</span><span class="vs">#' + e(num(st.rank)) + ic('arrow') + '#' + e(num(nw.rank)) + '</span><span class="muted">' + (nw.rank < st.rank ? 'Higher on Google than when you started. Lower number is better.' : nw.rank === st.rank ? 'Same spot as when you started.' : 'Lower than when you started. We\'re working on it.') + '</span></div>';
    return { title: 'Since You Joined', back: '#results', body: b + '</div>' };
  };
  R['results/visits'] = function () {
    var v = D.visits; if (!v) return null;
    var b = [['website', 'Website visits'], ['google_views', 'Google profile views'], ['directory_views', 'Directory views'], ['inquiries', 'New inquiries']].filter(function (k) { return v[k[0]] && isNum(v[k[0]].now); })
      .map(function (k) {
        var n = v[k[0]].now, pv = v[k[0]].prev;
        var m = meaning(k[0], n, pv, v);
        return statCard(k[1], n, pv, m);
      });
    return { title: 'Visits and views', back: '#results', body: '<p class="meta">This month</p>' + paged(b) };
  };
  R['results/week'] = function () {
    return { title: 'What we did', back: '#results', body: paged(arr(D.feed).slice().sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); }).map(function (f) { return '<div class="card"><p class="meta">' + e(day(f.date)) + '</p><p>' + e(f.text) + '</p></div>'; })) };
  };
  // Leads: every lead in full on this screen (call, text, email, won, lost) so nothing is a third tap.
  R['results/leads'] = function (id) {
    if (isTherapy()) {
      var q = D.inquiries || {};
      var qm = meaning('leads', q.this_month, q.last_month, null);
      return { title: 'Inquiries', back: '#results', body: '<div class="card stat"><span class="lbl">New inquiries this month</span><span class="big">' + e(num(isNum(q.this_month) ? q.this_month : 0)) + '</span>' + chg(q.this_month, q.last_month) + (qm ? '<span class="muted">' + e(qm) + '</span>' : '') + '</div><p class="note">For privacy we never show names or details here. Your inquiries go straight to you, the way you set up.</p>' };
    }
    var leads = arr(D.leads);
    if (id) leads = leads.filter(function (l) { return String(l.id) === id; });
    var won = arr(D.leads).filter(function (l) { return l.status === 'won' && isNum(l.amount); }).reduce(function (s, l) { return s + l.amount; }, 0);
    var sorted = leads.slice().sort(function (a, b) { return (a.status === 'new' ? 0 : 1) - (b.status === 'new' ? 0 : 1) || String(b.date).localeCompare(String(a.date)); });
    var b = '';
    if (!id && arr(D.leads).some(function (l) { return l.status === 'won'; })) b += '<div class="card stat"><span class="lbl">Money made from Booked Out leads</span><span class="big-money">' + e(money(won)) + '</span></div>';
    b += paged(sorted.map(leadCard));
    return { title: 'Leads', back: '#results', body: b || '<p>No leads yet.</p>' };
  };
  function leadCard(l) {
    var tel = String(l.phone || '').replace(/[^\d+]/g, ''), i = e(l.id);
    var st = l.status === 'won' ? 'Won' + (isNum(l.amount) ? ' ' + money(l.amount) : '') : l.status === 'lost' ? 'Lost' : 'New';
    var b = '<div class="card sect lead"><h2>' + e(l.name || 'New lead') + '</h2><p class="meta">' + e(day(l.date)) + ' · ' + e(st) + '</p>' + (l.note ? '<p>' + e(l.note) + '</p>' : '') + (l.phone ? '<p>' + e(phoneFmt(l.phone)) + '</p>' : '');
    b += '<div class="btns two">' + (tel ? '<a class="btn ghost" href="tel:' + e(tel) + '">' + ic('phone') + 'Call</a><a class="btn ghost" href="sms:' + e(tel) + '">Text</a>' : '') + (l.email ? '<a class="btn ghost" href="mailto:' + e(l.email) + '">Email</a>' : '') + '</div>';
    if (l.status === 'new') b += '<div class="btns two" data-box><button class="btn ghost" type="button" data-show="won-' + i + '">Mark won</button><button class="btn ghost" type="button" data-act="lead_lost" data-item="' + i + '">Mark lost</button></div>' +
      '<form class="sect" id="won-' + i + '" data-kind="lead_won" data-item="' + i + '" hidden><label for="amt-' + i + '">Job amount in dollars</label><input id="amt-' + i + '" name="amount" type="number" inputmode="decimal" min="0" step="any"><button class="btn ghost" type="submit">Save as won</button></form>';
    return b + '</div>';
  }
  R['results/reports'] = function () {
    var r = arr(D.reports).filter(function (x) { return safeUrl(x.url); }).sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); });
    return { title: 'Reports', back: '#results', body: paged(r.map(function (x) { return '<a class="row" href="' + e(x.url) + '" target="_blank" rel="noopener">' + ic('doc') + '<span class="t">' + e(x.title) + '<small>' + e(day(x.date)) + '</small></span>' + ic('chev', 'chev') + '</a>'; })) };
  };
  R['results/coming'] = function () {
    var today = new Date().toISOString().slice(0, 10);
    var r = arr(D.coming).filter(function (x) { return String(x.date) >= today; }).sort(function (a, b) { return String(a.date).localeCompare(String(b.date)); });
    return { title: 'Coming up', back: '#results', body: '<p class="note">Posts and emails going out in your name.</p>' + (r.length ? paged(r.map(function (x) { return '<div class="card"><p class="meta">' + e(day(x.date)) + ' · ' + (x.kind === 'email' ? 'Email' : 'Post') + '</p><p>' + e(x.title) + '</p></div>'; })) : '<p>Nothing on the calendar yet.</p>') };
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
    return { title: 'Message us', back: '#messages', body: '<form class="sect" data-kind="message"><label for="m">Your message</label><textarea id="m" name="text" required></textarea><button class="btn" type="submit">Send</button></form>' + noIdentity() + '<p class="note">We answer within 1 business day. Our answer shows in Emails.</p>' };
  };
  // Emails: the full text of every email, newest first, right on this screen.
  R['messages/mail'] = function (id) {
    var m = arr(D.correspondence).slice().sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); });
    if (id) m = m.filter(function (y) { return String(y.id) === id; });
    return { title: 'Emails', back: '#messages', body: m.length ? paged(m.map(function (x) {
      return '<article class="card mail sect"><p class="meta">' + (x.dir === 'out' ? 'From Booked Out' : 'From you') + ' · ' + e(day(x.date)) + '</p>' + (x.subject ? '<h2>' + e(x.subject) + '</h2>' : '') + '<p class="txt">' + e(x.text) + '</p></article>';
    })) : '<p>No emails yet.</p>' };
  };
  R['messages/priorities'] = function () {
    var lbl = { received: 'Received', planned: 'Planned', done: 'Done' };
    return { title: 'Your Priorities', back: '#messages', body: '<form class="sect" data-kind="priority"><label for="pr">Tell us what matters most to your business right now, or anything you\'d like us to add.</label><textarea id="pr" name="text" required></textarea><button class="btn" type="submit">Send</button></form>' + noIdentity() +
      paged(arr(D.priorities).map(function (x) { var s = lbl[x.status] ? x.status : 'received'; return '<div class="card"><p class="meta">' + e(day(x.date)) + ' <span class="chip ' + s + '">' + lbl[s] + '</span></p><p>' + e(x.text) + '</p></div>'; })) };
  };
  R['messages/rate'] = function () {
    return { title: 'How Are We Doing?', back: '#messages', body: '<p class="note">Totally optional.</p><form class="sect" data-kind="rating"><fieldset class="plainset"><legend class="legend">Tap a star (optional)</legend><div class="starpick">' +
      [1, 2, 3, 4, 5].map(function (n) { return '<button type="button" data-star="' + n + '" aria-pressed="false" aria-label="' + n + ' ' + plural(n, 'star', 'stars') + '">★</button>'; }).join('') + '</div></fieldset><input type="hidden" name="stars" value=""><label for="rt">Anything we could do better? We read every note.</label><textarea id="rt" name="text"></textarea><button class="btn" type="submit">Send</button></form>' };
  };

  // MORE (B28 to B37)
  R.more = function () {
    var c = counts(), own = D.role === 'owner';
    return { title: 'More', body: hub([
      row('#more/business', 'My Business', '', 0, 'shop'),
      row('#more/photos', isTherapy() ? 'Office photos' : 'Snap and send photos', '', 0, 'cam'),
      row('#more/vacation', 'Vacation mode: ' + (D.vacation ? 'on' : 'off'), '', 0, 'sun'),
      arr(D.todo).length ? row('#more/todo', 'Your to-do', '', c.todo, 'list') : '',
      arr(D.paperwork).length ? row('#more/paperwork', 'Paperwork and deadlines', '', c.paper, 'cal') : '',
      own && D.billing ? row('#more/billing', 'Billing', '', 0, 'card') : '',
      arr(D.addons).length ? row('#more/addons', 'Add-ons', '', 0, 'plus') : '',
      row('#more/refer', 'Know a Business Owner?', '', 0, 'gift'),
      own ? row('#more/staff', 'Add my office manager', '', 0, 'user') : ''
    ].concat(own ? billingRows() : [], helpRows())) };
  };
  // My Business: every field editable right here (one field per page when they don't all fit). Sends only what changed.
  var BF = [['hours', 'Hours'], ['services', 'Services'], ['holidays', 'Holiday closures'], ['area', 'Service area']];
  R['more/business'] = function () {
    var bz = D.business || {};
    var st = bz.status === 'sent' ? '<div class="banner">We got your changes' + (bz.sent_at ? ' on ' + e(day(bz.sent_at)) : '') + '. We\'ll update them everywhere.</div>'
      : bz.status === 'done' ? '<div class="banner">' + ic('check') + '<span class="t">Updated everywhere' + (bz.done_at ? ' on ' + e(day(bz.done_at)) : '') + '.</span></div>' : '';
    var items = BF.map(function (f) {
      var cur = (bz.pending && bz.pending[f[0]]) || bz[f[0]] || '';
      return '<div class="field"><label for="bf-' + f[0] + '">' + f[1] + '</label><textarea class="short" id="bf-' + f[0] + '" name="' + f[0] + '" data-was="' + e(cur) + '" placeholder="Not set yet">' + e(cur) + '</textarea></div>';
    });
    return { title: 'My Business', back: '#more', body: st + '<form class="sect" data-kind="business_update">' + paged(items) + '<button class="btn" type="submit">Send changes</button></form><p class="note">We update it on Google, your website and the directories.</p>' };
  };
  var photos = [];
  R['more/photos'] = function () {
    var th = isTherapy();
    var b = th ? '<div class="banner">Office and practice photos only, never anything about your own clients.</div>' : '<p>Snap your work, your team or your van. We use them in your posts.</p>';
    b += '<p class="note">Up to 5 photos at a time.</p>';
    b += '<input type="file" id="cam" accept="image/*" capture="environment" hidden><input type="file" id="pick" accept="image/*" multiple hidden>';
    b += '<div class="thumbs" id="thumbs"></div><p class="err" id="perr" hidden></p>';
    b += '<form class="sect" data-kind="photos" id="pform"><div class="btns" id="pbtns"></div><label for="pn">Anything we should know? (optional)</label><input type="text" id="pn" name="text"></form>';
    return { title: th ? 'Office and practice photos' : 'Snap and send photos', back: '#more', body: b, after: photoUi };
  };
  function photoUi() {
    var th = isTherapy();
    function draw() {
      $('#thumbs').innerHTML = photos.map(function (p, i) { return /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(p) ? '<img src="' + p + '" alt="Photo ' + (i + 1) + '">' : ''; }).join('');
      $('#pbtns').innerHTML = photos.length
        ? '<button class="btn" type="submit">Send ' + photos.length + ' ' + plural(photos.length, 'photo', 'photos') + '</button>' + (photos.length < 5 ? '<button class="btn ghost" type="button" id="padd">Add another</button>' : '')
        : '<button class="btn" type="button" id="ptake">' + ic('cam') + (th ? 'Take an office or practice photo' : 'Take a photo') + '</button><button class="btn ghost" type="button" id="pchoose">Choose from my photos</button>';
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
  // Makes each photo smaller before sending (long side 1600 px, JPEG), so 5 photos fit in one send.
  function shrink(file) {
    return new Promise(function (res) {
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        var s = Math.min(1, 1600 / Math.max(img.width, img.height)), c = document.createElement('canvas');
        c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
        res(c.toDataURL('image/jpeg', 0.8));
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
    return { title: 'Your to-do', back: '#more', body: '<p><b>' + done + ' of ' + t.length + ' done</b></p><div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pct + '"><i data-pct="' + pct + '"></i></div><p class="note">Only things you alone can do. We handle the rest.</p>' +
      (open.length ? paged(open.map(function (x) { return '<div class="card sect"><p>' + e(x.text) + '</p><button class="btn ghost" type="button" data-act="todo_done" data-item="' + e(x.id) + '">I did this</button></div>'; })) : '<div class="card allset">' + ic('check') + '<b>All done. Thank you!</b></div>') };
  };
  R['more/paperwork'] = function () {
    var p = arr(D.paperwork).slice().sort(function (a, b) { return String(a.due).localeCompare(String(b.due)); });
    return { title: 'Paperwork and deadlines', back: '#more', body: paged(p.map(function (x) {
      var n = daysTo(x.due), when = n == null ? '' : n > 1 ? 'in ' + n + ' days' : n === 1 ? 'tomorrow' : n === 0 ? 'today' : Math.abs(n) + ' ' + plural(Math.abs(n), 'day', 'days') + ' late';
      return '<div class="card"><p><b>' + e(x.title) + '</b></p><p class="' + (n != null && n <= 7 ? 'err' : 'meta') + '">Due ' + e(day(x.due)) + (when ? ', ' + when : '') + '</p>' + (x.note ? '<p class="note">' + e(x.note) + '</p>' : '') + '</div>';
    })) };
  };
  // Billing: view only. Past charges and receipts right on this screen.
  R['more/billing'] = function (sub) {
    var b = D.billing; if (!b || D.role !== 'owner') return null;
    if (sub === 'change') return { title: 'Pause or cancel', back: '#more/billing', body: pauseForm() };
    var body = '<div class="card sect"><p class="meta">Your package</p><h2>' + e(b.package || 'Booked Out') + '</h2>';
    if (b.free) body += '<p><b>No charge</b>' + (b.free_until ? ' until ' + e(day(b.free_until)) : '') + '</p>';
    else {
      if (isNum(b.price)) body += '<p>' + e(money(b.price)) + ' a month</p>';
      if (b.next_charge_date) body += '<p>Next charge: <b>' + (isNum(b.next_amount) ? e(money(b.next_amount)) + ' on ' : '') + e(day(b.next_charge_date)) + '</b></p><p class="note">Charged to the card on file.</p>';
      var ahead = int(b.paid_ahead_months, 0, 120);
      if (ahead) body += '<p>Paid ahead: ' + ahead + ' ' + plural(ahead, 'month', 'months') + ' left</p>';
    }
    body += '</div>';
    var dd = b.next_charge_date && !b.free ? daysTo(b.next_charge_date) : null;
    if (dd != null && dd >= 0 && dd <= 7) body = '<div class="banner gold">Your next charge is ' + (dd === 0 ? 'today' : 'in ' + dd + ' ' + plural(dd, 'day', 'days')) + '.</div>' + body;
    var past = arr(b.past).slice().sort(function (x, y) { return String(y.date).localeCompare(String(x.date)); });
    if (past.length) body += '<h2 class="h-sm">Past charges</h2>' + paged(past.map(function (p) {
      var t = (isNum(p.amount) ? money(p.amount) + ' · ' : '') + day(p.date);
      return safeUrl(p.receipt_url) ? '<a class="row" href="' + e(p.receipt_url) + '" target="_blank" rel="noopener">' + ic('doc') + '<span class="t">' + e(t) + '<small>See receipt</small></span>' + ic('chev', 'chev') + '</a>' : '<div class="card"><p>' + e(t) + '</p></div>';
    }));
    if (safeUrl(b.square_link)) body += '<div class="list"><a class="row" href="' + e(b.square_link) + '" target="_blank" rel="noopener">' + ic('card') + '<span class="t">Change my card<small>Opens our secure Square page</small></span>' + ic('chev', 'chev') + '</a></div>';
    body += pauseForm();
    return { title: 'Billing', back: '#more', body: body };
  };
  // Owner only: every receipt (newest first) and the card page open in one tap from More, so 2 taps from Home.
  function billingRows() {
    var b = D.billing; if (!b) return [];
    var rows = arr(b.past).filter(function (p) { return safeUrl(p.receipt_url); }).sort(function (x, y) { return String(y.date).localeCompare(String(x.date)); }).map(function (p) {
      return '<a class="row" href="' + e(p.receipt_url) + '" target="_blank" rel="noopener">' + ic('doc') + '<span class="t">Receipt: ' + e((isNum(p.amount) ? money(p.amount) + ' · ' : '') + day(p.date)) + '</span>' + ic('chev', 'chev') + '</a>';
    });
    if (safeUrl(b.square_link)) rows.push('<a class="row" href="' + e(b.square_link) + '" target="_blank" rel="noopener">' + ic('card') + '<span class="t">Change my card</span>' + ic('chev', 'chev') + '</a>');
    return rows;
  }
  function pauseForm() {
    var q = D.billing_request;
    if (q && q.status !== 'done') return '<section class="sect"><h2 class="h-sm">Pause or cancel</h2><div class="banner">We got your ' + (q.kind === 'cancel_request' ? 'cancel' : 'pause') + ' request on ' + e(day(q.date)) + '. We\'ll reply within 1 business day.</div></section>';
    return '<section class="sect"><h2 class="h-sm">Pause or cancel</h2><p>Tell us what you\'d like. Rickey will reach out within 1 business day. Nothing changes until you hear from us.</p><form class="sect" data-kind="pause_request" id="pc"><label for="pcn">Anything we should know? (optional)</label><textarea class="short" id="pcn" name="text"></textarea><div class="btns two"><button class="btn ghost" type="submit">Ask to pause</button><button class="btn ghost" type="button" data-cancel>Ask to cancel</button></div></form></section>';
  }
  R['more/addons'] = function () {
    return { title: 'Add-ons', back: '#more', body: paged(arr(D.addons).map(function (a) {
      return '<div class="card sect"><h2>' + e(a.title) + '</h2>' + (a.text ? '<p>' + e(a.text) + '</p>' : '') + (a.interested ? '<p class="chip done">We\'ll be in touch</p>' : '<button class="btn ghost" type="button" data-act="addon_interest" data-item="' + e(a.id) + '">I\'m interested</button>') + '</div>';
    })) };
  };
  // How-to guides and "Put the app on your phone": rows on the More screen itself (each opens in one tap).
  function helpRows() {
    var standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    var items = arr(D.help).filter(function (h) { return safeUrl(h.url); }).map(function (h) {
      return '<a class="row" href="' + e(h.url) + '" target="_blank" rel="noopener">' + ic(h.kind === 'video' ? 'cam' : 'help') + '<span class="t">' + e(h.title) + '<small>' + (h.kind === 'video' ? 'How-to video' : 'How-to guide') + '</small></span>' + ic('chev', 'chev') + '</a>';
    });
    if (!standalone) items.unshift('<a class="row" href="' + BASE + 'install">' + ic('dl') + '<span class="t">Put the app on your phone<small>No app store download needed</small></span>' + ic('chev', 'chev') + '</a>');
    return items;
  }
  R['more/help'] = function () { var items = helpRows(); return { title: 'How-to help', back: '#more', body: items.length ? paged(items) : '<p>Guides are on the way.</p>' }; };
  R['more/refer'] = function () {
    return { title: 'Know a Business Owner?', back: '#more', body: '<p>Know someone who could use more jobs? Send us their name. We\'ll reach out kindly.</p><form class="sect" data-kind="referral"><label for="rn">Owner\'s name</label><input id="rn" name="name" type="text" required autocomplete="off"><label for="re">Their email or phone</label><input id="re" name="contact" type="text" required autocomplete="off"><button class="btn" type="submit">Send</button></form>' };
  };
  R['more/staff'] = function () {
    if (D.role !== 'owner') return null;
    var s = D.staff;
    if (s) return { title: 'Office manager', back: '#more', body: '<div class="card sect"><p><b>' + e(s.name) + '</b> has their own link. They can\'t see billing.</p><p class="linkbox">' + e(s.link) + '</p><button class="btn ghost" type="button" data-copy="' + e(s.link) + '">Copy their link</button></div><button class="btn" type="button" data-act="staff_link_off">Turn off their link</button>' };
    return { title: 'Add my office manager', back: '#more', body: '<p>Give one staff member their own private link. They can approve posts and send us messages, but they can\'t see billing. You can turn it off anytime.</p><form class="sect" data-kind="staff_link_add"><label for="sn2">Their name</label><input id="sn2" name="name" type="text" required autocomplete="off"><label for="se2">Their email</label><input id="se2" name="email" type="email" autocomplete="off"><button class="btn" type="submit">Send them their link</button></form><p class="note">We email them their private link. No email? Leave it empty and you can copy the link instead.</p>' };
  };

  // ---------- taps
  function onClick(ev) {
    if (ev.target.closest('[data-notip]')) { showTip = false; ls('tipseen', '1'); var tp = $('#tip'); if (tp) tp.remove(); return; }
    var t = ev.target.closest('[data-back],[data-show],[data-act],[data-star],[data-copy],[data-undo],[data-cancel],[data-go]');
    if (!t) return;
    if (t.hasAttribute('data-back')) { location.hash = t.getAttribute('data-back'); return; }
    if (t.hasAttribute('data-go')) { pending = null; hold = false; var g = t.getAttribute('data-go') || '#home'; if (location.hash === g) render(); else location.hash = g; return; }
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
    if (k === 'business_update') {
      var ch = {};
      $$('textarea', f).forEach(function (ta) { if (ta.value.trim() && ta.value.trim() !== (ta.getAttribute('data-was') || '').trim()) ch[ta.name] = ta.value.trim(); });
      if (!Object.keys(ch).length) return err(f, 'Change something first, then tap Send changes.');
      d = ch;
    }
    if (k === 'photos') {
      d.photos = photos.slice(); if (!d.photos.length) return;
      if (d.photos.join('').length > 5.5 * 1024 * 1024) return err(f, 'Those photos are too big together. Please send fewer at a time.');
    }
    send(k, d);
  }
  function err(f, m) { var p = f.querySelector('.err') || f.appendChild(Object.assign(document.createElement('p'), { className: 'err' })); p.textContent = m; }

  // Plain sentences only: never a raw server code.
  var ERR = {
    'please type something': 'Please type something first.', 'please say what to change': 'Please say what to change.',
    'please pick what and when': 'Please pick a special and when to run it.', 'please tap a star or type a note': 'Tap a star or type a note first.',
    'please add their name': 'Please add their name.', 'please add an email or phone': 'Please add their email or phone.',
    'that email looks wrong': 'That email address looks wrong. Please check it.', 'up to 5 photos at a time': 'Up to 5 photos at a time, please.',
    'each photo must be under 4 MB': 'One of those photos is too big. Please try another.', 'photos only': 'Photos only, please.',
    'nothing to update': 'Change something first.', 'please type the job amount in dollars': 'Please type the job amount in dollars, like 450.',
    'too big': 'Those photos are too big together. Please send fewer at a time.',
    'you already have an office manager link; turn it off first': 'You already have an office manager link. Turn it off first.',
    'owner only': 'Only the owner can do that.', 'too late to undo': 'Too late to undo. Send us a message and we\'ll fix it.'
  };
  function plainError(j, status) {
    if (j && j.error === 'too many' && j.message) return String(j.message);
    if (j && ERR[j.error]) return ERR[j.error];
    if (status === 404) return 'This link isn\'t working anymore. Please use the newest link we emailed you.';
    return OOPS;
  }

  // ---------- send, 10 s Undo, then "Done, we've got it." (B10)
  var NEXT = { approve_post: ['posts', '#approve/posts', 'Next post'], change_post: ['posts', '#approve/posts', 'Next post'],
    approve_reply: ['replies', '#approve/reviews', 'Next reply'], change_reply: ['replies', '#approve/reviews', 'Next reply'] };
  var rids = {};
  function ridFor(kind, data) { var k = kind + '|' + JSON.stringify(data).slice(0, 2000); if (!rids[k]) rids[k] = 'r' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10); return { k: k, id: rids[k] }; }
  function send(kind, data) {
    var box = $('#screen .body');
    var rq = ridFor(kind, data);
    $$('button', box).forEach(function (b) { b.disabled = true; });
    fetch('/api/app/action', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: T, kind: kind, data: data, rid: rq.id }) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, status: r.status, j: j }; }); }, function () { return { net: true }; })
      .then(function (x) {
        if (x.net) throw new Error('No signal. Please try again in a minute.');
        if (!x.ok || !x.j.ok) throw new Error(plainError(x.j, x.status));
        delete rids[rq.k];
        if (kind === 'photos') photos = [];
        var next = null, nx = NEXT[kind];
        if (nx && data.item) {
          var L = arr((D.approvals || {})[nx[0]]);
          L.forEach(function (it) { if (String(it.id) === data.item) it.status = kind.indexOf('approve') === 0 ? 'approved' : 'change'; });
          if (pend(L).length) next = { go: nx[1], label: nx[2] };
        }
        pending = { id: x.j.id, kind: kind, item: data.item, left: int((x.j.undo_ms || 10000) / 1000, 1, 60), staff: x.j.staff_link || '', emailed: !!x.j.emailed, next: next };
        showPending();
      })
      .catch(function (e2) {
        $$('button', box).forEach(function (b) { b.disabled = false; });
        var m = String(e2 && e2.message || '');
        if (!m || /^(TypeError|Failed|NetworkError|Load failed)/.test(m)) m = OOPS;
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
      var p = pending;
      pending = null; hold = true;
      var b2 = $('#screen .body');
      if (b2) b2.innerHTML = '<div class="card done-box" role="status" aria-live="polite">' + ic('check') + '<p class="big">Done, we\'ve got it.</p>' +
        (p.staff ? (p.emailed ? '<p>We\'re emailing them their link now. Here it is too, just in case:</p>' : '<p>Their private link:</p>') + '<p class="linkbox">' + e(p.staff) + '</p><button class="btn ghost" type="button" data-copy="' + e(p.staff) + '">Copy their link</button>' : '') +
        (p.next ? '<button class="btn" type="button" data-go="' + p.next.go + '">' + p.next.label + '</button><button class="btn ghost" type="button" data-go="#home">Back to Home</button>'
          : '<button class="btn" type="button" data-go="#home">Back to Home</button>') + '</div>';
      load();
    }, 1000);
  }
  function doUndo() {
    if (!pending) return;
    var p = pending;
    clearInterval(timer);
    fetch('/api/app/undo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: T, id: p.id }) })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        pending = null; hold = true;
        if (j.ok && NEXT[p.kind] && p.item) arr((D.approvals || {})[NEXT[p.kind][0]]).forEach(function (it) { if (String(it.id) === p.item) it.status = 'new'; });
        var b = $('#screen .body');
        b.innerHTML = '<div class="card done-box" role="status">' + (j.ok ? '<p class="big">Undone</p><p>Nothing was sent.</p>' : '<p class="big">Too late to undo</p><p>No problem. Send us a message and we\'ll fix it.</p>') + '<button class="btn" type="button" data-go="#home">Back to Home</button></div>';
        load();
      })
      .catch(function () {
        pending = null; hold = true;
        var b = $('#screen .body');
        if (b) b.innerHTML = '<div class="card done-box" role="status">' + ic('check') + '<p class="big">No signal</p><p>Your undo didn\'t go through. ' + (/^approve|special/.test(p.kind) ? 'We\'ll still get your approval.' : 'We\'ll still get it.') + ' Send us a message if you want it changed.</p><button class="btn" type="button" data-go="#home">Back to Home</button></div>';
      });
  }

  // ---------- go: show the saved copy at once (weak signal), then fetch the newest
  if (D) start();
  load();
  setInterval(function () { if (!pending && !hold && document.visibilityState === 'visible') load(); }, 5 * 60 * 1000);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible' && Date.now() - fetchedAt > 60000 && !pending && !hold) load(); });
})();
