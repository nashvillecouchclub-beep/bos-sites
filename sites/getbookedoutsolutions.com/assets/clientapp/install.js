/* Booked Out app - "put it on your phone" page (D1). Picks the right help for the phone:
   Android Chrome: one big Install button. iPhone Safari: 3 big step pictures. iPhone Chrome or Edge: their own
   Share > Add to Home Screen steps. Inside an email or social app: how to open the link in a real browser, with a copy button. */
(function () {
  'use strict';
  var boot = JSON.parse(document.getElementById('boot').textContent);
  var link = location.origin + '/app/' + String(boot.token || '').replace(/[^a-f0-9]/g, '') + '/';
  var ua = navigator.userAgent || '';
  var ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  var android = /Android/.test(ua);
  var inApp = /FBAN|FBAV|Instagram|LinkedInApp|GSA\/|Line\/|Snapchat|Twitter|; wv\)|GoogleApp|YahooMobile|Outlook|Gmail/i.test(ua);
  var iosChrome = ios && /CriOS/.test(ua) && !inApp, iosEdge = ios && /EdgiOS/.test(ua) && !inApp;
  var iosOther = ios && /FxiOS|OPiOS|DuckDuckGo|YaBrowser/.test(ua);
  var iosSafari = ios && /Safari\//.test(ua) && !/CriOS|EdgiOS/.test(ua) && !iosOther && !inApp;
  var standalone = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone;
  var how = document.getElementById('how');
  var deferred = null;
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(function () {});

  // Simple phone drawings (viewBox 120 x 120). Text sits well inside its box so nothing is clipped.
  var phone = function (inner) { return '<svg viewBox="0 0 120 120" role="img" aria-hidden="true"><rect x="12" y="4" width="96" height="112" rx="12" fill="#16204A"/><rect x="17" y="12" width="86" height="96" rx="6" fill="#F6F1E7"/>' + inner + '</svg>'; };
  var shareIcon = function (x, y) { return '<g transform="translate(' + x + ' ' + y + ')"><rect x="-6" y="-4" width="12" height="11" rx="2" fill="none" stroke="#2D3E86" stroke-width="2"/><path d="M0 -10v10M-4 -6l4 -4 4 4" fill="none" stroke="#2D3E86" stroke-width="2" stroke-linecap="round"/></g>'; };
  var shareBottom = phone('<rect x="17" y="90" width="86" height="18" fill="#E3DACA"/>' + shareIcon(60, 99) + '<circle cx="60" cy="98" r="12" fill="none" stroke="#C08A23" stroke-width="3"/>');
  var shareTop = phone('<rect x="17" y="12" width="86" height="16" fill="#E3DACA"/><rect x="21" y="16" width="58" height="8" rx="4" fill="#fff"/>' + shareIcon(92, 21) + '<circle cx="92" cy="20" r="10" fill="none" stroke="#C08A23" stroke-width="3"/>');
  var addRow = phone('<rect x="21" y="36" width="78" height="14" rx="3" fill="#fff" stroke="#D8CFBF"/>' +
    '<rect x="21" y="54" width="78" height="18" rx="3" fill="#fff" stroke="#C08A23" stroke-width="2.5"/><text x="27" y="66" font-size="7.5" font-family="sans-serif" fill="#0A0F26">Add to Home Screen</text>' +
    '<rect x="21" y="76" width="78" height="14" rx="3" fill="#fff" stroke="#D8CFBF"/>');
  var addDone = phone('<text x="84" y="26" font-size="9" font-weight="700" font-family="sans-serif" fill="#2D3E86" text-anchor="middle">Add</text><circle cx="84" cy="23" r="11" fill="none" stroke="#C08A23" stroke-width="3"/><image href="/assets/clientapp/icon-192.png" x="40" y="42" width="40" height="40"/><text x="60" y="96" text-anchor="middle" font-size="8" font-family="sans-serif" fill="#0A0F26">Booked Out</text>');
  var copyBtn = '<button class="btn" type="button" id="copy">Copy my link</button><p class="linkbox">' + link.replace(/[<>&"]/g, '') + '</p>';
  function steps(first, firstText) {
    return '<ol class="steps"><li>' + first + '<div><b>1. Tap Share</b>' + firstText + '</div></li><li>' + addRow + '<div><b>2. Tap Add to Home Screen</b>Scroll down a little if you don\'t see it.</div></li><li>' + addDone + '<div><b>3. Tap Add</b>Booked Out is now on your home screen.</div></li></ol>';
  }

  function render() {
    if (standalone) { how.innerHTML = '<div class="banner">It\'s on your phone already. Open Booked Out from your home screen.</div>'; return; }
    if (ios && inApp) {
      how.innerHTML = '<div class="card sect"><h2>Open this in Safari first</h2><p>You opened this inside another app. Copy your link, open Safari, and paste it in the address bar. Or tap the three dots or the compass button and choose "Open in Safari".</p>' + copyBtn + '</div>';
    } else if (iosSafari) {
      how.innerHTML = steps(shareBottom, 'The square with the arrow, at the bottom of Safari.');
    } else if (iosChrome || iosEdge) {
      how.innerHTML = steps(shareTop, iosChrome ? 'The square with the arrow, in the address bar at the top of Chrome.' : 'The square with the arrow, next to the address bar in Edge.');
    } else if (ios) {
      how.innerHTML = '<div class="card sect"><h2>Open this in Safari</h2><p>Adding to your home screen works best in Safari. Copy your link, open Safari, and paste it in the address bar.</p>' + copyBtn + '</div>';
    } else if (android && inApp) {
      how.innerHTML = '<div class="card sect"><h2>Open this in Chrome first</h2><p>Copy your link, open Chrome, and paste it in the address bar. Or tap the three dots at the top and choose "Open in Chrome".</p>' + copyBtn + '</div>';
    } else if (android) {
      how.innerHTML = '<button class="btn" type="button" id="inst"' + (deferred ? '' : ' hidden') + '>Install Booked Out</button>' +
        '<div class="card sect" id="manual"' + (deferred ? ' hidden' : '') + '><h2>Two taps in Chrome</h2><p>Tap the three dots at the top right, then "Add to Home screen" or "Install app".</p></div>';
      var b = document.getElementById('inst');
      if (b) b.onclick = function () { if (!deferred) return; deferred.prompt(); deferred.userChoice.then(function (c) { if (c && c.outcome === 'accepted') how.innerHTML = '<div class="banner">Done. Booked Out is on your home screen.</div>'; deferred = null; }); };
    } else {
      how.innerHTML = '<div class="card sect"><h2>On your phone</h2><p>To put this on your phone, open this same link on your phone.</p>' + copyBtn + '</div>' +
        (deferred ? '<button class="btn ghost" type="button" id="inst">Also install it on this computer</button>' : '') +
        '<div class="card sect"><h2>On this computer</h2><p>In Chrome or Edge, click the install button at the right end of the address bar. In other browsers, bookmark this page.</p></div>';
      var d = document.getElementById('inst');
      if (d) d.onclick = function () { deferred.prompt(); deferred = null; };
    }
    var c = document.getElementById('copy');
    if (c) c.onclick = function () {
      (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject()).then(function () { c.textContent = 'Copied. Now open your browser and paste it.'; }, function () { window.prompt('Copy this link:', link); });
    };
  }
  window.addEventListener('beforeinstallprompt', function (ev) { ev.preventDefault(); deferred = ev; render(); });
  window.addEventListener('appinstalled', function () { how.innerHTML = '<div class="banner">Done. Booked Out is on your home screen.</div>'; });
  render();
})();
