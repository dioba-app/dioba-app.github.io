/* GitHub Pages also publishes these files at dioba-app.github.io. Visitors there go to the same page on
   dioba.app, the real site (where the forms, the API and Sync work). Runs first, before anything else. */
(function () {
  if (/(^|\.)github\.io$/i.test(location.hostname)) {
    location.replace('https://dioba.app' + location.pathname + location.search + location.hash);
  }
})();

/* =====================================================================
   Dioba links. EDIT THESE LINES ONLY: every page uses them.
   A link starting with / stays on dioba.app; a full https:// link opens in a new tab.
   Every form on dioba.app sends to dioba.app's own API (/api/signup); nothing goes to Google Forms.
   ===================================================================== */
var LINKS = {
  download:  '/sheet.html',     // "Get the Google Sheet" buttons: dioba.app's own form
  reserve:   '/reserve.html',   // "Reserve a founding spot" buttons: dioba.app's own form
  sheetCopy: 'https://docs.google.com/spreadsheets/d/1TZGSvdEtvChH6zByU0w9phutg1T2ECYjJluoVdYKcaU/copy',   // the Google Sheet people get after the form (opens Google's "Make a copy")
  email:     'hello@dioba.app'
};
/* ===================================================================== */

(function () {
  function set(a, key, url) {
    url = String(url || '').trim();
    if (!url || url.indexOf('PASTE_') === 0) return;   // keep the link already in the HTML
    if (key === 'email') { a.href = 'mailto:' + url.replace(/^mailto:/i, ''); if (a.hasAttribute('data-show')) a.textContent = url.replace(/^mailto:/i, ''); return; }
    if (url.charAt(0) === '/') { a.href = url; a.removeAttribute('target'); a.removeAttribute('rel'); return; }   // a page on dioba.app
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    a.href = url; a.target = '_blank'; a.rel = 'noopener';
  }
  function start() {
    var links = document.querySelectorAll('[data-link]');
    for (var i = 0; i < links.length; i++) set(links[i], links[i].getAttribute('data-link'), LINKS[links[i].getAttribute('data-link')]);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
