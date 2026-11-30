/* Booked Out app - "Email me my link" (B13). Same answer whether or not the email is on file. */
(function () {
  'use strict';
  var f = document.getElementById('lost'), msg = document.getElementById('msg');
  f.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var btn = f.querySelector('button'); btn.disabled = true;
    fetch('/api/app/lost-link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: f.email.value.trim() }) })
      .then(function (r) { return r.json(); })
      .then(function (j) { msg.textContent = j.ok ? j.message : 'Please check your email address and try again.'; if (!j.ok) btn.disabled = false; })
      .catch(function () { msg.textContent = 'No signal. Please try again in a minute.'; btn.disabled = false; });
  });
})();
