/* Booked Out app - "put it on your phone" page (D1). Picks the right help for the phone:
   Android Chrome: one big Install button. iPhone Safari: 3 big step pictures.
   iPhone in another browser or inside an email app: how to open the link in Safari, with a copy button. */
(function () {
  'use strict';
  var boot = JSON.parse(document.getElementById('boot').textContent);
  var link = location.origin + '/app/' + boot.token + '/';
  var ua = navigator.userAgent || '';
  var ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  var android = /Android/.test(ua);
  var inApp = /FBAN|FBAV|Instagram|LinkedInApp|GSA\/|Line\/|Snapchat|Twitter|; wv\)|GoogleApp|YahooMobile|Outlook|Gmail/i.test(ua);
  var iosOther = ios && /CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo|YaBrowser/.test(ua);
  var iosSafari = ios && /Safari\//.test(ua) && !iosOther && !inApp;
  var standalone = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone;
  var how = document.getElementById('how');
  var deferred = null;
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(function () {});

  var SVG = function (inner) { return '<svg viewBox="0 0 120 120" role="img" aria-hidden="true"><rect x="22" y="6" width="76" height="108" rx="12" fill="#16204A"/><rect x="27" y="14" width="66" height="92" rx="6" fill="#F6F1E7"/>' + inner + '</svg>'; };
  var share = SVG('<rect x="27" y="88" width="66" height="18" fill="#E3DACA"/><g transform="translate(60 96)"><rect x="-6" y="-4" width="12" height="11" rx="2" fill="none" stroke="#2D3E86" stroke-width="2"/><path d="M0 -10v10M-4 -6l4 -4 4 4" fill="none" stroke="#2D3E86" stroke-width="2" stroke-linecap="round"/></g><circle cx="60" cy="96" r="13" fill="none" stroke="#EDB547" stroke-width="3"/>');
  var add = SVG('<rect x="31" y="40" width="58" height="12" rx="3" fill="#fff" stroke="#D8CFBF"/><rect x="31" y="56" width="58" height="14" rx="3" fill="#fff" stroke="#EDB547" stroke-width="2.5"/><text x="35" y="66" font-size="7" font-family="sans-serif" fill="#0A0F26">Add to Home Screen</text><rect x="80" y="59" width="7" height="7" rx="1.5" fill="none" stroke="#0A0F26"/><path d="M83.5 60.5v4M81.5 62.5h4" stroke="#0A0F26"/><rect x="31" y="74" width="58" height="12" rx="3" fill="#fff" stroke="#D8CFBF"/>');
  var done = SVG('<text x="80" y="27" font-size="9" font-weight="700" font-family="sans-serif" fill="#2D3E86">Add</text><circle cx="86" cy="24" r="11" fill="none" stroke="#EDB547" stroke-width="3"/><image href="/assets/clientapp/icon-192.png" x="40" y="44" width="40" height="40"/><text x="60" y="96" text-anchor="middle" font-size="8" font-family="sans-serif" fill="#0A0F26">Booked Out</text>');
  var copyBtn = '<button class="btn" type="button" id="copy">Copy my link</button><p class="linkbox">' + link.replace(/[<>&"]/g, '') + '</p>';

  function render() {
    if (standalone) { how.innerHTML = '<div class="banner">It\'s on your phone already. Open Booked Out from your home screen.</div>'; return; }
    if (ios && !iosSafari) {
      how.innerHTML = '<div class="card sect"><h2>Open this in Safari first</h2><p>Adding to your home screen works in Safari. Copy your link, open Safari, and paste it in the address bar.</p>' + copyBtn +
        '<p class="note">Or tap the three dots or the compass button at the bottom of this screen and choose "Open in Safari".</p></div>';
    } else if (iosSafari) {
      how.innerHTML = '<ol class="steps"><li>' + share + '<div><b>1. Tap Share</b>The square with the arrow, at the bottom of Safari.</div></li><li>' + add + '<div><b>2. Tap Add to Home Screen</b>Scroll down a little if you don\'t see it.</div></li><li>' + done + '<div><b>3. Tap Add</b>Booked Out is now on your home screen.</div></li></ol>';
    } else if (android && inApp) {
      how.innerHTML = '<div class="card sect"><h2>Open this in Chrome first</h2><p>Copy your link, open Chrome, and paste it in the address bar. Or tap the three dots at the top and choose "Open in Chrome".</p>' + copyBtn + '</div>';
    } else if (android) {
      how.innerHTML = '<button class="btn" type="button" id="inst"' + (deferred ? '' : ' hidden') + '>Install Booked Out</button>' +
        '<div class="card sect" id="manual"' + (deferred ? ' hidden' : '') + '><h2>Two taps in Chrome</h2><p>Tap the three dots at the top right, then "Add to Home screen" or "Install app".</p></div>';
      var b = document.getElementById('inst');
      if (b) b.onclick = function () { if (!deferred) return; deferred.prompt(); deferred.userChoice.then(function (c) { if (c && c.outcome === 'accepted') how.innerHTML = '<div class="banner">Done. Booked Out is on your home screen.</div>'; deferred = null; }); };
    } else {
      how.innerHTML = (deferred ? '<button class="btn" type="button" id="inst">Install Booked Out on this computer</button>' : '') +
        '<div class="card sect"><h2>On your computer</h2><p>In Chrome or Edge, click the install button at the right end of the address bar. In other browsers, bookmark this page.</p></div>' +
        '<div class="card sect"><h2>On your phone</h2><p>Open your Booked Out email on your phone and tap the app link there. Then come back to this page.</p></div>';
      var d = document.getElementById('inst');
      if (d) d.onclick = function () { deferred.prompt(); deferred = null; };
    }
    var c = document.getElementById('copy');
    if (c) c.onclick = function () {
      (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject()).then(function () { c.textContent = 'Copied. Now open Safari or Chrome and paste it.'; }, function () { window.prompt('Copy this link:', link); });
    };
  }
  window.addEventListener('beforeinstallprompt', function (ev) { ev.preventDefault(); deferred = ev; render(); });
  window.addEventListener('appinstalled', function () { how.innerHTML = '<div class="banner">Done. Booked Out is on your home screen.</div>'; });
  render();
})();
