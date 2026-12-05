// Dioba's own date and month picker, in the site's style, replacing the browser's built-in calendar.
// Every <input type="date"> and <input type="month"> on the page becomes a button that opens a small calendar.
// The input itself stays (as a hidden field with the same name and id), so forms send the same "2026-12-05" or
// "2026-12", min and max still apply, and code that reads or sets .value, or listens for input/change, keeps working.
// Keyboard: arrows move, Page Up/Down change month (or year), Home/End, Enter picks, Escape closes.
// Add data-native to an input to keep the browser's own picker; data-empty="..." is the text shown when it's empty.
(function () {
  'use strict';
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
  var proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  var ymd = function (y, m, d) { return y + '-' + pad(m + 1) + (d ? '-' + pad(d) : ''); };
  var today = function () { var t = new Date(); return { y: t.getFullYear(), m: t.getMonth(), d: t.getDate() }; };

  var CSS = '' +
    '.dp{position:relative;display:inline-block;max-width:100%}' +
    '.dp-btn{display:inline-flex;align-items:center;justify-content:space-between;gap:8px;width:100%;min-height:40px;text-align:left;cursor:pointer;font:inherit;color:var(--ink,#2B1E17)}' +
    '.dp-btn .dp-empty{color:var(--ink-soft,#66544A)}' +
    '.dp-btn svg{width:16px;height:16px;flex:none;opacity:.7}' +
    '.dp-pop{position:fixed;z-index:1000;top:0;left:0;width:17.5rem;max-width:calc(100vw - 32px);background:var(--surface,#F9F5EF);' +
      'border:1px solid var(--line,#D9CBBB);border-radius:var(--r-lg,14px);box-shadow:0 12px 32px rgba(43,30,23,.16);padding:12px;font-size:14px;color:var(--ink,#2B1E17)}' +
    '.dp-pop[hidden]{display:none}' +
    '.dp-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px}' +
    '.dp-head b{font-weight:700}' +
    '.dp-nav{width:32px;height:32px;border-radius:999px;border:1px solid var(--line,#D9CBBB);background:transparent;cursor:pointer;font:inherit;font-size:16px;line-height:1;color:inherit}' +
    '.dp-nav:hover{background:var(--paper,#EFE7DC)}' +
    '.dp-grid{display:grid;gap:2px}' +
    '.dp-grid.days{grid-template-columns:repeat(7,1fr)}' +
    '.dp-grid.months{grid-template-columns:repeat(3,1fr);gap:6px}' +
    '.dp-wd{text-align:center;font-size:12px;font-weight:600;color:var(--ink-soft,#66544A);padding:4px 0}' +
    '.dp-cell{height:34px;border:0;border-radius:8px;background:transparent;font:inherit;color:inherit;cursor:pointer}' +
    '.dp-grid.months .dp-cell{height:40px}' +
    '.dp-cell:hover{background:var(--paper,#EFE7DC)}' +
    '.dp-cell.out{color:var(--ink-soft,#66544A);opacity:.55}' +
    '.dp-cell.now{box-shadow:inset 0 0 0 1.5px var(--caramel,#B5652E)}' +
    '.dp-cell[aria-selected="true"]{background:var(--primary,#2B1E17);color:#fff;font-weight:700}' +
    '.dp-cell:disabled{opacity:.3;cursor:default;background:transparent}' +
    '.dp-cell:focus-visible,.dp-nav:focus-visible,.dp-foot button:focus-visible{outline:2px solid var(--caramel,#B5652E);outline-offset:1px}' +
    '.dp-foot{display:flex;justify-content:space-between;gap:8px;margin-top:10px;padding-top:10px;border-top:1px solid var(--rule,#E6DACB)}' +
    '.dp-foot button{border:0;background:transparent;font:inherit;font-weight:600;color:var(--ink,#2B1E17);text-decoration:underline;text-underline-offset:3px;cursor:pointer;padding:4px 2px}' +
    '@media print{.dp-pop{display:none!important}}';

  function addStyle() {
    if (document.getElementById('dp-style')) return;
    var s = document.createElement('style'); s.id = 'dp-style'; s.textContent = CSS; document.head.appendChild(s);
  }

  var ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>';

  function enhance(input) {
    if (input.dataset.dpDone || input.hasAttribute('data-native')) return;
    input.dataset.dpDone = '1';
    var mode = input.type === 'month' ? 'month' : 'date';
    var min = input.getAttribute('min') || '', max = input.getAttribute('max') || '';
    var required = input.required;
    var empty = input.getAttribute('data-empty') || (mode === 'month' ? 'Choose a month' : 'Choose a date');

    var wrap = document.createElement('span'); wrap.className = 'dp';
    var btn = document.createElement('button'); btn.type = 'button'; btn.className = (input.className || 'input') + ' dp-btn';
    btn.setAttribute('aria-haspopup', 'dialog'); btn.setAttribute('aria-expanded', 'false');
    if (input.style.width) wrap.style.width = input.style.width;
    if (input.getAttribute('aria-label')) btn.setAttribute('aria-label', input.getAttribute('aria-label'));
    var pop = document.createElement('div'); pop.className = 'dp-pop'; pop.hidden = true;
    pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', mode === 'month' ? 'Choose a month' : 'Choose a date');
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(btn); wrap.appendChild(pop); wrap.appendChild(input);
    input.type = 'hidden';
    input.removeAttribute('required');

    // Code that sets .value (the calculator does) updates the button too
    Object.defineProperty(input, 'value', {
      configurable: true,
      get: function () { return proto.get.call(input); },
      set: function (v) { proto.set.call(input, v); label(); }
    });

    function parse(v) {
      var m = mode === 'month' ? /^(\d{4})-(\d{2})$/.exec(v || '') : /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || '');
      return m ? { y: +m[1], m: +m[2] - 1, d: mode === 'date' ? +m[3] : 1 } : null;
    }
    function label() {
      var p = parse(proto.get.call(input));
      btn.innerHTML = (p ? '<span>' + (mode === 'month' ? MONTHS[p.m] + ' ' + p.y : p.d + ' ' + SHORT[p.m] + ' ' + p.y) + '</span>'
        : '<span class="dp-empty">' + empty.replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }) + '</span>') + ICON;
    }
    function allowed(v) { return (!min || v >= min.slice(0, v.length)) && (!max || v <= max.slice(0, v.length)); }
    function set(v) {
      proto.set.call(input, v); label();
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }

    var view, focusKey;                 // the month (or year) shown, and which cell has focus
    function open() {
      var p = parse(proto.get.call(input)) || today();
      view = { y: p.y, m: p.m };
      focusKey = mode === 'month' ? ymd(p.y, p.m) : ymd(p.y, p.m, p.d);
      pop.hidden = false; btn.setAttribute('aria-expanded', 'true');
      draw(true);
      place();
      window.addEventListener('scroll', place, true); window.addEventListener('resize', place);
    }
    // Next to the button: below it, or above when there's no room below; kept inside the window
    function place() {
      if (pop.hidden) return;
      var b = btn.getBoundingClientRect(), h = pop.offsetHeight, w = pop.offsetWidth;
      var below = b.bottom + 6, above = b.top - 6 - h;
      var top = below + h > window.innerHeight - 8 && above >= 8 ? above : below;
      var left = Math.max(8, Math.min(b.left, window.innerWidth - 8 - w));
      pop.style.top = Math.round(top) + 'px'; pop.style.left = Math.round(left) + 'px';
    }
    function close(focusBtn) {
      if (pop.hidden) return;
      pop.hidden = true; btn.setAttribute('aria-expanded', 'false');
      window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place);
      if (focusBtn) btn.focus();
    }

    function draw(focus) {
      var sel = proto.get.call(input), now = today(), html = '';
      var title = mode === 'month' ? String(view.y) : MONTHS[view.m] + ' ' + view.y;
      html += '<div class="dp-head"><button type="button" class="dp-nav" data-go="-1" aria-label="' + (mode === 'month' ? 'Previous year' : 'Previous month') + '">‹</button>' +
        '<b aria-live="polite">' + title + '</b><button type="button" class="dp-nav" data-go="1" aria-label="' + (mode === 'month' ? 'Next year' : 'Next month') + '">›</button></div>';
      if (mode === 'month') {
        html += '<div class="dp-grid months" role="grid">';
        for (var i = 0; i < 12; i++) {
          var k = ymd(view.y, i);
          html += '<button type="button" class="dp-cell' + (view.y === now.y && i === now.m ? ' now' : '') + '" data-v="' + k + '" aria-label="' + MONTHS[i] + ' ' + view.y + '"' +
            ' aria-selected="' + (sel === k) + '" tabindex="' + (k === focusKey ? 0 : -1) + '"' + (allowed(k) ? '' : ' disabled') + '>' + SHORT[i] + '</button>';
        }
      } else {
        html += '<div class="dp-grid days" role="grid">';
        for (var w = 0; w < 7; w++) html += '<div class="dp-wd" aria-hidden="true">' + DAYS[w] + '</div>';
        var first = new Date(view.y, view.m, 1), lead = (first.getDay() + 6) % 7;      // Monday first
        var start = new Date(view.y, view.m, 1 - lead);
        for (var c = 0; c < 42; c++) {
          var dt = new Date(start.getFullYear(), start.getMonth(), start.getDate() + c);
          var kk = ymd(dt.getFullYear(), dt.getMonth(), dt.getDate());
          var isNow = dt.getFullYear() === now.y && dt.getMonth() === now.m && dt.getDate() === now.d;
          html += '<button type="button" class="dp-cell' + (dt.getMonth() !== view.m ? ' out' : '') + (isNow ? ' now' : '') + '" data-v="' + kk + '"' +
            ' aria-label="' + dt.getDate() + ' ' + MONTHS[dt.getMonth()] + ' ' + dt.getFullYear() + '" aria-selected="' + (sel === kk) + '" tabindex="' + (kk === focusKey ? 0 : -1) + '"' +
            (allowed(kk) ? '' : ' disabled') + '>' + dt.getDate() + '</button>';
        }
      }
      html += '</div><div class="dp-foot">' +
        '<button type="button" data-act="now">' + (mode === 'month' ? 'This month' : 'Today') + '</button>' +
        (required ? '' : '<button type="button" data-act="clear">Clear</button>') + '</div>';
      pop.innerHTML = html;
      place();
      if (focus) {
        var f = pop.querySelector('[data-v="' + focusKey + '"]:not(:disabled)') || pop.querySelector('.dp-cell:not(:disabled)');
        if (f) { f.tabIndex = 0; f.focus(); }
      }
    }

    function moveFocus(stepDays) {
      var p = parse(focusKey) || today();
      var d = mode === 'month' ? new Date(p.y, p.m + stepDays, 1) : new Date(p.y, p.m, p.d + stepDays);
      focusKey = mode === 'month' ? ymd(d.getFullYear(), d.getMonth()) : ymd(d.getFullYear(), d.getMonth(), d.getDate());
      if (mode === 'month') view.y = d.getFullYear(); else { view.y = d.getFullYear(); view.m = d.getMonth(); }
      draw(true);
    }
    function page(n) {
      if (mode === 'month') { view.y += n; var p = parse(focusKey); focusKey = ymd(view.y, p ? p.m : 0); }
      else {
        var q = parse(focusKey) || { d: 1 };
        var d = new Date(view.y, view.m + n, 1); view.y = d.getFullYear(); view.m = d.getMonth();
        var last = new Date(view.y, view.m + 1, 0).getDate();
        focusKey = ymd(view.y, view.m, Math.min(q.d, last));
      }
      draw(true);
    }

    btn.addEventListener('click', function () { if (pop.hidden) open(); else close(true); });
    btn.addEventListener('keydown', function (e) { if (e.key === 'ArrowDown' && pop.hidden) { e.preventDefault(); open(); } });
    pop.addEventListener('click', function (e) {
      var t = e.target.closest('button'); if (!t || t.disabled) return;
      if (t.dataset.go) return page(+t.dataset.go);
      if (t.dataset.v) { set(t.dataset.v); return close(true); }
      if (t.dataset.act === 'clear') { set(''); return close(true); }
      if (t.dataset.act === 'now') {
        var n = today(), v = mode === 'month' ? ymd(n.y, n.m) : ymd(n.y, n.m, n.d);
        if (allowed(v)) { set(v); close(true); }
      }
    });
    pop.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); return close(true); }
      if (!e.target.classList.contains('dp-cell')) return;
      var step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: mode === 'month' ? -3 : -7, ArrowDown: mode === 'month' ? 3 : 7 }[e.key];
      if (step) { e.preventDefault(); return moveFocus(step); }
      if (e.key === 'PageUp' || e.key === 'PageDown') { e.preventDefault(); return page(e.key === 'PageUp' ? -1 : 1); }
      if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        var cells = [].slice.call(pop.querySelectorAll('.dp-cell:not(.out):not(:disabled)'));
        var c = e.key === 'Home' ? cells[0] : cells[cells.length - 1];
        if (c) { focusKey = c.dataset.v; draw(true); }
      }
    });
    document.addEventListener('mousedown', function (e) { if (!pop.hidden && !wrap.contains(e.target)) close(false); });
    wrap.addEventListener('focusout', function (e) { if (!pop.hidden && e.relatedTarget && !wrap.contains(e.relatedTarget)) close(false); });
    label();
  }

  function run() {
    addStyle();
    [].forEach.call(document.querySelectorAll('input[type="date"], input[type="month"]'), enhance);
  }
  window.diobaDatePicker = { enhance: enhance };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run); else run();
})();
