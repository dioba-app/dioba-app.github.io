/* Sign-up forms: send to dioba.app's own API and show errors in place.
   Without JavaScript the form still posts normally and the server redirects to the thank-you page. */
(function () {
  function wire(form) {
    var status = form.querySelector('[data-status]'), button = form.querySelector('button[type=submit]');
    form.addEventListener('submit', function (e) {
      if (!window.fetch || !window.FormData) return;
      e.preventDefault();
      if (!form.reportValidity()) return;
      var data = {};
      new FormData(form).forEach(function (v, k) { data[k] = String(v); });
      button.disabled = true; status.textContent = 'Sending...'; status.className = 'form-status';
      fetch(form.action, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' }, body: JSON.stringify(data) })
        .then(function (r) { return r.json().catch(function () { return { ok: false }; }).then(function (j) { return { r: r, j: j }; }); })
        .then(function (x) {
          if (x.j.ok) { window.location.href = form.getAttribute('data-thanks'); return; }
          status.textContent = x.j.error || (x.r.status >= 502 ? 'Dioba is down for a moment, most likely for an update. Please try again in a minute.'
            : 'Something went wrong. Please try again, or email hello@dioba.app.');
          status.className = 'form-status err'; button.disabled = false;
        })
        .catch(function () {
          status.textContent = 'Could not reach dioba.app. Check your connection and try again.';
          status.className = 'form-status err'; button.disabled = false;
        });
    });
  }
  function init() { Array.prototype.forEach.call(document.querySelectorAll('form[data-signup]'), wire); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
