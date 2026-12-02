/* =====================================================================
   Dioba links. EDIT THESE LINES ONLY: every page uses them.
   A link starting with / stays on dioba.app; a full https:// link opens in a new tab.
   Every form on dioba.app sends to dioba.app's own API (/api/signup); nothing goes to Google Forms.
   ===================================================================== */
var LINKS = {
  download:  '/sheet.html',     // "Get the Google Sheet" buttons: dioba.app's own form
  reserve:   '/reserve.html',   // "Reserve a founding spot" buttons: dioba.app's own form
  sheetCopy: 'PASTE_GOOGLE_SHEET_LINK_HERE',   // the Google Sheet people get after the form, e.g. https://docs.google.com/spreadsheets/d/<id>/copy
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
