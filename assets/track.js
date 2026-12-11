/* Dioba's free tools: anonymous counts of what people do, plus the optional "what would bring you back" box.
   Each action is sent once per page visit as a bare name (for example "calc_print"). Nothing about the visitor is
   sent or kept: no cookie, no id, no page contents, and the server stores only a count per day. */
(function () {
  'use strict';
  var sent = {};

  function track(name) {
    if (sent[name]) return;
    sent[name] = 1;
    var body = 'name=' + encodeURIComponent(name);
    try {
      if (navigator.sendBeacon && navigator.sendBeacon('/api/event', new Blob([body], { type: 'application/x-www-form-urlencoded' }))) return;
    } catch (e) { /* fall through */ }
    try {
      fetch('/api/event', { method: 'POST', body: body, keepalive: true, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    } catch (e) { /* counting is best effort */ }
  }

  function on(selector, type, name) {
    Array.prototype.forEach.call(document.querySelectorAll(selector), function (el) {
      el.addEventListener(type, function () { track(name); });
    });
  }

  function inAsk(el) { return el && el.closest && el.closest('.ask'); }

  // Rev-share calculator
  var statement = document.getElementById('statement');
  if (statement && document.getElementById('print')) {
    ['input', 'change'].forEach(function (type) {
      document.addEventListener(type, function (e) { if (!inAsk(e.target) && e.target.id !== 'csvFile') track('calc_start'); }, true);
    });
    var file = document.getElementById('csvFile');
    if (file) file.addEventListener('change', function () { if (file.files && file.files.length) track('calc_csv_import'); });
    on('#csv', 'click', 'calc_csv_download');
    on('#print', 'click', 'calc_print');
    on('#remindGoogle, #remindIcs', 'click', 'calc_remind');
    on('#statement a[href="/signup"]', 'click', 'calc_sync_click');
  }

  // Steam payout calculator
  if (document.getElementById('sp-form')) {
    on('#sp-form input', 'input', 'steam_used');
    on('.cta a[href="/calculator/"]', 'click', 'steam_to_calc');
  }

  // The optional question box. Works without JavaScript too (the server sends people back with ?thanks=1).
  var ask = document.querySelector('form.ask');
  if (!ask) return;
  var done = ask.querySelector('.ask-done'), err = ask.querySelector('.ask-err'), btn = ask.querySelector('button[type=submit]');
  function finished() {
    Array.prototype.forEach.call(ask.querySelectorAll('.ask-fields'), function (el) { el.hidden = true; });
    done.hidden = false;
  }
  if (/[?&]thanks=1/.test(location.search)) finished();
  ask.addEventListener('submit', function (e) {
    if (!window.fetch) return;
    e.preventDefault();
    var data = {};
    Array.prototype.forEach.call(ask.elements, function (el) { if (el.name) data[el.name] = el.value; });
    btn.disabled = true;
    err.hidden = true;
    fetch(ask.action, { method: 'POST', body: JSON.stringify(data), headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' } })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok && j.ok, error: j.error }; }); })
      .then(function (r) {
        if (r.ok) return finished();
        err.textContent = r.error || 'That did not send. Please try again.';
        err.hidden = false;
        btn.disabled = false;
      })
      .catch(function () {
        err.textContent = 'That did not send. Check your connection and try again.';
        err.hidden = false;
        btn.disabled = false;
      });
  });
})();
