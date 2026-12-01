/* =====================================================================
   Dioba links. EDIT THESE LINES ONLY: every page uses them.
   A link starting with / stays on dioba.app; a full https:// link opens in a new tab.
   ===================================================================== */
var LINKS = {
  download:  '/sheet.html',     // "Get the Google Sheet" buttons: dioba.app's own form
  reserve:   '/reserve.html',   // "Reserve a founding spot" buttons: dioba.app's own form
  sheetCopy: 'PASTE_GOOGLE_SHEET_LINK_HERE',   // the Google Sheet people get after the form, e.g. https://docs.google.com/spreadsheets/d/<id>/copy
  email:     'hello@dioba.app'
};
// Used while dioba.app's API isn't answering (before it's installed, or on a copy of the site without it)
var FALLBACK_LINKS = {
  download: 'https://docs.google.com/forms/d/e/1FAIpQLSdmkvRK4De76SSM5qLAhP_gMtjqZ52sU_YuRro4MiieJv_djQ/viewform',
  reserve:  'https://docs.google.com/forms/d/e/1FAIpQLSdpxrUon5rGOvNQc1cNCPMiDYmcLWiIUJ3HKNJ19Cbf06XjMg/viewform'
};
/* ===================================================================== */

(function () {
  function set(a, key, url) {
    url = String(url || '').trim();
    if (!url || url.indexOf('PASTE_') === 0) return;   // keep the fallback link in the HTML
    if (key === 'email') { a.href = 'mailto:' + url.replace(/^mailto:/i, ''); if (a.hasAttribute('data-show')) a.textContent = url.replace(/^mailto:/i, ''); return; }
    if (url.charAt(0) === '/') { a.href = url; a.removeAttribute('target'); a.removeAttribute('rel'); return; }   // a page on dioba.app
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    a.href = url; a.target = '_blank'; a.rel = 'noopener';
  }
  function wire(apiUp) {
    var links = document.querySelectorAll('[data-link]');
    for (var i = 0; i < links.length; i++) {
      var a = links[i], key = a.getAttribute('data-link');
      var url = LINKS[key];
      if (!apiUp && FALLBACK_LINKS[key] && String(url).charAt(0) === '/') url = FALLBACK_LINKS[key];
      set(a, key, url);
    }
  }
  function apiStatus(cb) {
    var cached = null;
    try { cached = sessionStorage.getItem('dioba-api'); } catch (e) {}
    if (cached) return cb(cached === 'up');
    if (!window.fetch) return cb(false);
    fetch('/api/health', { cache: 'no-store' }).then(function (r) { return r.ok ? r.text() : ''; })
      .then(function (t) { var up = t.trim() === 'ok'; try { sessionStorage.setItem('dioba-api', up ? 'up' : 'down'); } catch (e) {} cb(up); })
      .catch(function () { cb(false); });
  }
  function start() {
    var cached = null;
    try { cached = sessionStorage.getItem('dioba-api'); } catch (e) {}
    wire(cached === 'up');            // best guess right away
    apiStatus(function (up) { wire(up); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
