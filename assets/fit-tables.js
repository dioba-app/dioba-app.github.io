// No sideways scrolling: a table that is wider than its box shows each row as a card instead ("Revenue  €3,100.00"),
// with the column names taken from the table's header row. Tables that fit stay tables. It checks again when the
// window is resized and when a table is redrawn (the calculator redraws its results as you type).
// Applies to tables directly inside .wrap (Dioba Sync) or .scroll (the calculator); add data-nofit to opt a table out.
(function () {
  'use strict';
  var CSS = '@media screen{' +
    'table.stacked,table.stacked tbody,table.stacked tfoot,table.stacked tr,table.stacked td{display:block;width:100%}' +
    'table.stacked thead,table.stacked tr.fit-head{display:none}' +
    'table.stacked tr{padding:10px 0;border-bottom:1px solid var(--line,#D9CBBB)}' +
    'table.stacked tr:last-child{border-bottom:0}' +
    'table.stacked td{display:flex;justify-content:space-between;align-items:center;gap:12px;text-align:right;border:0;padding:4px 14px;white-space:normal;min-height:0}' +
    'table.stacked td::before{content:attr(data-label);flex:none;max-width:55%;text-align:left;font-size:.8rem;font-weight:600;color:var(--ink-soft,#66544A)}' +
    'table.stacked td[data-label=""]::before{content:none}' +
    'table.stacked td[data-label=""]{justify-content:flex-start;text-align:left}' +
    'table.stacked tr>td:first-child{display:block;font-weight:700;text-align:left;font-size:1rem}' +          // the card's title
    'table.stacked tr>td:first-child::before{content:none}' +
    'table.stacked tr.has-sub{border-bottom:0;padding-bottom:0}' +                                             // a row and its follow-up line are one card
    'table.stacked td input,table.stacked td select{max-width:60%}' +
    'table.stacked td:empty{display:none}' +
    '}';

  function addStyle() {
    if (document.getElementById('fit-style')) return;
    var s = document.createElement('style'); s.id = 'fit-style'; s.textContent = CSS; document.head.appendChild(s);
  }

  // Each cell gets data-label = its column's name (from <thead>, or a first row made only of <th>)
  function label(table) {
    var head = table.tHead && table.tHead.rows[0];
    if (!head) {
      var first = table.rows[0];
      if (first && first.cells.length && [].every.call(first.cells, function (c) { return c.tagName === 'TH'; })) { head = first; first.classList.add('fit-head'); }
    }
    if (!head) return;
    var names = [];
    [].forEach.call(head.cells, function (c) { for (var k = 0; k < (c.colSpan || 1); k++) names.push(c.textContent.replace(/\s+/g, ' ').trim()); });
    [].forEach.call(table.rows, function (row) {
      if (row === head || row.parentNode === table.tHead) return;
      var i = 0;
      [].forEach.call(row.cells, function (c) {
        if (!c.hasAttribute('data-label') || c.dataset.fitAuto) { c.setAttribute('data-label', (c.colSpan || 1) > 1 ? '' : (names[i] || '')); c.dataset.fitAuto = '1'; }
        i += c.colSpan || 1;
      });
    });
  }

  function fit(table) {
    var box = table.parentElement;
    table.classList.remove('stacked');
    if (table.offsetParent === null) return;                       // hidden: check when it's shown
    if (table.scrollWidth > box.clientWidth + 1 || box.scrollWidth > box.clientWidth + 1) table.classList.add('stacked');
  }

  function tables() { return document.querySelectorAll('.wrap > table:not([data-nofit]), .scroll > table:not([data-nofit]):not(.team)'); }
  function all() { [].forEach.call(tables(), function (t) { label(t); fit(t); }); }

  var queued = false;
  function soon() { if (queued) return; queued = true; requestAnimationFrame(function () { queued = false; all(); }); }

  function run() {
    addStyle(); all();
    window.addEventListener('resize', soon);
    if ('MutationObserver' in window) {
      var mo = new MutationObserver(function (list) {
        for (var i = 0; i < list.length; i++) { var n = list[i].target; if (n.closest && n.closest('.wrap, .scroll')) return soon(); }
      });
      mo.observe(document.body, { childList: true, subtree: true });
    }
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(soon);   // widths change once the fonts load
  }
  window.diobaFitTables = all;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run); else run();
})();
