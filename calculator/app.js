// The free calculator: inputs, results, statements, CSV export and import. Moved out of index.html for the CSP.
(function () {
  var KEY = 'dioba-calc-v1';
  var state;

  function blank() {
    var d = new Date();
    return { advance: 0, currency: '€', startMonth: d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'),
             team: [{ name: '', role: '', share: 0.1, starts: 'first', cap: null, flat: null, flatWhen: 'once' }], revenue: [0, 0, 0], recoupFlat: false };
  }
  function load() {
    try { var s = JSON.parse(localStorage.getItem(KEY)); if (s && s.team && s.revenue) return s; } catch (e) {}
    return DiobaEngine.exampleInput();
  }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {} }

  var MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  function monthLabel(i) {
    var parts = String(state.startMonth || '2026-01').split('-');
    var y = parseInt(parts[0], 10) || 2026, mo = (parseInt(parts[1], 10) || 1) - 1 + i;
    y += Math.floor(mo / 12); mo = ((mo % 12) + 12) % 12;
    return MONTHS[mo] + ' ' + y;
  }
  function money(x) {
    var v = Math.abs(x) < 0.005 ? 0 : x;
    return (v < 0 ? '\u2212' : '') + state.currency + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  var UNIT = { '€': 'euro', '$': 'dollar', '£': 'pound' };
  function firstLabel() { return 'From first ' + (UNIT[state.currency] || 'euro'); }
  function personName(p, i) { return (p.name && p.name.trim()) || 'Person ' + (i + 1); }
  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    for (var k in (attrs || {})) { if (k === 'class') e.className = attrs[k]; else e.setAttribute(k, attrs[k]); }
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function renderInputs() {
    document.getElementById('advance').value = state.advance || '';
    document.getElementById('currency').value = state.currency;
    document.getElementById('startMonth').value = state.startMonth;
    var tb = document.getElementById('teamBody'); tb.innerHTML = '';
    state.team.forEach(function (p, i) {
      var tr = el('tr');
      var name = el('input', { type: 'text', 'aria-label': 'Name', placeholder: 'Name', value: p.name || '' });
      var role = el('input', { type: 'text', 'aria-label': 'Role', placeholder: 'e.g. Composer', value: p.role || '' });
      var share = el('input', { 'aria-label': 'Share %', type: 'number', min: '0', max: '100', step: '0.1', inputmode: 'decimal',
                                 value: p.share ? +(p.share * 100).toFixed(4) : '' });
      var starts = el('select', { 'aria-label': 'Share starts' });
      [['first', firstLabel()], ['after', 'After recoupment']].forEach(function (o) {
        var opt = el('option', { value: o[0] }, o[1]); if (p.starts === o[0]) opt.selected = true; starts.appendChild(opt);
      });
      var cap = el('input', { 'aria-label': 'Cap', type: 'number', min: '0', step: '0.01', inputmode: 'decimal', placeholder: 'No cap',
                               value: p.cap === null || p.cap === undefined ? '' : p.cap });
      var flat = el('input', { 'aria-label': 'Flat pay', type: 'number', min: '0', step: '0.01', inputmode: 'decimal', placeholder: 'None',
                                value: p.flat === null || p.flat === undefined || p.flat === 0 ? '' : p.flat });
      var flatWhen = el('select', { 'aria-label': 'Flat pay paid' });
      [['once', 'One-time'], ['monthly', 'Monthly']].forEach(function (o) {
        var opt = el('option', { value: o[0] }, o[1]); if ((p.flatWhen || 'once') === o[0]) opt.selected = true; flatWhen.appendChild(opt);
      });
      var del = el('button', { class: 'remove', type: 'button', 'aria-label': 'Remove ' + personName(p, i), title: 'Remove' }, '×');
      name.oninput = function () { p.name = name.value; del.setAttribute('aria-label', 'Remove ' + personName(p, i)); update(); };
      role.oninput = function () { p.role = role.value; update(); };
      share.oninput = function () { p.share = (parseFloat(share.value) || 0) / 100; update(); };
      starts.onchange = function () { p.starts = starts.value; update(); };
      cap.oninput = function () { p.cap = cap.value === '' ? null : parseFloat(cap.value) || 0; update(); };
      flat.oninput = function () { p.flat = flat.value === '' ? null : parseFloat(flat.value) || 0; update(); };
      flatWhen.onchange = function () { p.flatWhen = flatWhen.value; update(); };
      del.onclick = function () { state.team.splice(i, 1); renderInputs(); update(); };
      var LABELS = ['Name', 'Role', 'Share %', 'Share starts', 'Cap', 'Flat pay', 'Flat pay paid', ''];
      [name, role, share, starts, cap, flat, flatWhen, del].forEach(function (c, j) {
        var td = el('td', { 'data-label': LABELS[j] }); if (j === 2 || j === 4 || j === 5) td.className = 'num';
        td.appendChild(c); tr.appendChild(td);
      });
      tb.appendChild(tr);
    });
    renderMonths();
  }

  function renderMonths() {
    var box = document.getElementById('months'); box.innerHTML = '';
    state.revenue.forEach(function (v, i) {
      var lab = el('label', {}, monthLabel(i));
      var inp = el('input', { type: 'number', min: '0', step: '0.01', inputmode: 'decimal', value: v || '' });
      inp.oninput = function () { state.revenue[i] = parseFloat(inp.value) || 0; update(); };
      lab.appendChild(inp); box.appendChild(lab);
    });
  }

  function update() {
    save();
    document.getElementById('teamHint').textContent = '"' + firstLabel() + '" shares are paid on all revenue. "After recoupment" shares start once the advance is paid back. Leave the cap empty for no limit. Flat pay is a fixed amount on top of the share, paid once upfront or every month. Put the share at 0 for someone on flat pay only. Caps apply to the share, not to flat pay.';
    var r = DiobaEngine.compute(state);
    var hasOnce = r.upfrontTotal > 0;
    document.getElementById('recoupFlatWrap').hidden = !hasOnce;
    document.getElementById('recoupFlat').checked = !!state.recoupFlat;
    var warn = document.getElementById('shareWarn');
    warn.textContent = r.totals.overAllocated ? 'Shares add up to ' + Math.round(r.totals.shareTotal * 100) + '%, which is more than 100%.' : '';

    // Results table
    var t = document.getElementById('results'); t.innerHTML = '';
    var thead = el('thead'), hr = el('tr');
    ['Month', 'Revenue', 'Recouped'].concat(r.team.map(personName)).concat(['Left for studio'])
      .forEach(function (h, i) { hr.appendChild(el('th', i ? { class: 'num' } : {}, h)); });
    thead.appendChild(hr); t.appendChild(thead);
    var tb = el('tbody');
    function cell(tr, text, cls, note) {
      var td = el('td', cls ? { class: cls } : {}, text);
      if (note) td.appendChild(el('small', {}, note));
      tr.appendChild(td);
    }
    if (hasOnce) {
      var ur = el('tr', { class: 'upfront' });
      cell(ur, 'Upfront'); cell(ur, '\u2013', 'num'); cell(ur, '\u2013', 'num');
      r.upfront.forEach(function (x) { cell(ur, x ? money(x) : '\u2013', 'num', x ? 'flat fee' : ''); });
      cell(ur, money(-r.upfrontTotal), 'num studio', 'paid by studio');
      tb.appendChild(ur);
    }
    r.months.forEach(function (m) {
      var tr = el('tr');
      cell(tr, monthLabel(m.index)); cell(tr, money(m.revenue), 'num'); cell(tr, money(m.recouped), 'num');
      m.payouts.forEach(function (p) { cell(tr, money(p.total), 'num', p.flat ? 'incl. ' + money(p.flat) + ' flat' : ''); });
      cell(tr, money(m.studio), 'num studio');
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    var tf = el('tfoot'), fr = el('tr');
    var recTotal = r.months.reduce(function (s, m) { return s + m.recouped; }, 0);
    cell(fr, 'Total'); cell(fr, money(r.totals.revenue), 'num'); cell(fr, money(recTotal), 'num');
    r.totals.allPerPerson.forEach(function (x, i) { var f = r.totals.flatPerPerson[i]; cell(fr, money(x), 'num', f ? 'incl. ' + money(f) + ' flat' : ''); });
    cell(fr, money(r.totals.studio), 'num');
    tf.appendChild(fr); t.appendChild(tf);

    renderStatementPickers(r);
    renderStatement(r);
  }

  function renderStatementPickers(r) {
    var ps = document.getElementById('stPerson'), ms = document.getElementById('stMonth');
    var pv = ps.value, mv = ms.value;
    ps.innerHTML = ''; ms.innerHTML = '';
    r.team.forEach(function (p, i) { ps.appendChild(el('option', { value: i }, personName(p, i))); });
    r.months.forEach(function (m) { ms.appendChild(el('option', { value: m.index }, monthLabel(m.index))); });
    if (pv !== '' && +pv < r.team.length) ps.value = pv;
    ms.value = mv !== '' && +mv < r.months.length ? mv : String(Math.max(0, r.months.length - 1));
  }

  function round2(x) { return Math.round((x + Number.EPSILON) * 100) / 100; }
  function renderStatement(r) {
    var box = document.getElementById('stPaper'); box.innerHTML = '';
    var pi = +document.getElementById('stPerson').value, mi = +document.getElementById('stMonth').value;
    if (!r.team.length || !r.months.length) { box.appendChild(el('p', { class: 'hint' }, 'Add a person in step 2 and a month in step 3 to see a statement.')); return; }
    var p = r.team[pi], m = r.months[mi], po = m.payouts[pi];
    var brand = el('div', { class: 'brand' });
    var wm = el('img', { src: '../assets/logo.svg', alt: 'Dioba', class: 'st-logo', width: '318', height: '92' });
    brand.appendChild(wm); brand.appendChild(el('span', { class: 'small' }, monthLabel(mi)));
    box.appendChild(brand);
    box.appendChild(el('h3', {}, 'Revenue-share statement, ' + monthLabel(mi)));
    var hasShare = (+p.share || 0) > 0, flatAmt = +p.flat || 0, monthlyFlat = p.flatWhen === 'monthly' && flatAmt > 0, onceFlat = p.flatWhen !== 'monthly' && flatAmt > 0;
    var terms = [];
    if (hasShare) terms.push(+(p.share * 100).toFixed(2) + '% ' + (p.starts === 'after' ? 'after recoupment' : firstLabel().toLowerCase()));
    if (monthlyFlat) terms.push(money(flatAmt) + ' flat pay every month');
    if (onceFlat) terms.push(money(flatAmt) + ' one-time flat fee');
    var who = personName(p, pi) + (p.role ? ', ' + p.role : '') + (terms.length ? ', ' + terms.join(' + ') : '');
    box.appendChild(el('p', { class: 'who' }, who));

    // Where this month's money went
    if (m.revenue > 0) {
      var bar = el('div', { class: 'st-split', role: 'img' });
      // Only this person's amount is shown. Everyone else is combined, so a statement never reveals a colleague's pay.
      var parts = [];
      if (m.recouped > 0) parts.push(['Advance paid back', m.recouped, '#1A2740']);
      if (po.amount > 0) parts.push(['You', po.amount, '#22797A']);
      var others = round2(m.revenue - m.recouped - po.amount);
      if (others > 0) parts.push(['Everyone else', others, '#C9D1DD']);
      parts.forEach(function (q) {
        var d = el('div'); d.style.flex = String(q[1]); d.style.background = q[2];
        bar.appendChild(d);
      });
      bar.setAttribute('aria-label', 'This month: ' + parts.map(function (q) { return q[0] + ' ' + money(q[1]); }).join(', '));
      box.appendChild(bar);
      box.appendChild(el('p', { class: 'st-split-key' }, 'Where this month\'s ' + money(m.revenue) + ' went: ' + parts.map(function (q) { return q[0].toLowerCase() + ' ' + money(q[1]); }).join(', ') + '.'));
    }

    var rows = [['Revenue received this month', money(m.revenue)]];
    if (hasShare) {
      rows.push(['Your share is calculated on', money(po.base)]);
      rows.push([monthlyFlat ? 'Your share this month' : 'Payable to you this month', money(po.amount), monthlyFlat ? '' : 'pay']);
    }
    if (monthlyFlat) {
      rows.push(['Flat pay this month', money(po.flat)]);
      rows.push(['Payable to you this month', money(po.total), 'pay']);
    }
    if (!hasShare && !monthlyFlat) rows.push(['Payable to you this month', money(po.total), 'pay']);
    if (onceFlat) rows.push(['One-time flat fee (paid upfront)', money(flatAmt)]);
    rows.push([(monthlyFlat || onceFlat) ? 'Paid to you so far, including flat pay' : 'Paid to you so far', money(po.paidSoFar)]);
    if (hasShare) rows.push(['Cap left', po.capLeft === null ? 'No cap' : money(po.capLeft)]);
    rows.push(['Advance still to recoup', money(m.leftToRecoup)]);
    rows.forEach(function (row) {
      var d = el('div', { class: 'statement-row' + (row[2] ? ' ' + row[2] : '') });
      d.appendChild(el('span', {}, row[0])); d.appendChild(el('span', {}, row[1])); box.appendChild(d);
    });
    box.appendChild(el('p', { class: 'fine' }, 'Calculated from the revenue and contract settings entered by the studio. Not legal, tax or financial advice. Made with the free Dioba calculator at dioba.app.'));
  }

  // A text cell that starts with = + - @ (a name someone typed) would run as a formula in Excel or Sheets: prefix it
  // with ' so it stays text. Numbers are left as numbers.
  function csvCell(c) {
    var s = String(c);
    if (typeof c === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  window.DiobaCsvCell = csvCell;   // for tests

  function csv() {
    var r = DiobaEngine.compute(state);
    var head = ['Month', 'Revenue', 'Recouped', 'Available to split'];
    r.team.forEach(function (p, i) { head.push(personName(p, i) + ' share', personName(p, i) + ' flat pay', personName(p, i) + ' total'); });
    var lines = [head.concat(['Left for studio'])];
    if (r.upfrontTotal > 0) {
      var up = ['Upfront', '', '', ''];
      r.upfront.forEach(function (x) { up.push(0, x, x); });
      lines.push(up.concat([-r.upfrontTotal]));
    }
    r.months.forEach(function (m) {
      var row = [monthLabel(m.index), m.revenue, m.recouped, m.available];
      m.payouts.forEach(function (p) { row.push(p.amount, p.flat, p.total); });
      lines.push(row.concat([m.studio]));
    });
    var text = lines.map(function (l) { return l.map(csvCell).join(','); }).join('\n');
    var a = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/csv' })), download: 'dioba-payouts.csv' });
    document.body.appendChild(a); a.click(); a.remove();
  }

  document.getElementById('advance').oninput = function (e) { state.advance = parseFloat(e.target.value) || 0; update(); };
  document.getElementById('currency').onchange = function (e) { state.currency = e.target.value; renderInputs(); update(); };
  document.getElementById('startMonth').oninput = function (e) { state.startMonth = e.target.value; renderMonths(); update(); };
  document.getElementById('addPerson').onclick = function () { state.team.push({ name: '', role: '', share: 0, starts: 'after', cap: null, flat: null, flatWhen: 'once' }); renderInputs(); update(); };
  document.getElementById('recoupFlat').onchange = function (e) { state.recoupFlat = e.target.checked; update(); };
  document.getElementById('addMonth').onclick = function () { state.revenue.push(0); renderMonths(); update(); };
  document.getElementById('removeMonth').onclick = function () { if (state.revenue.length > 1) { state.revenue.pop(); renderMonths(); update(); } };
  document.getElementById('loadExample').onclick = function () { undoState = JSON.parse(JSON.stringify(state)); state = DiobaEngine.exampleInput(); renderInputs(); update(); setStatus('Example loaded.', true); };
  var undoState = null;
  function setStatus(msg, undo, where) {
    var statusEl = document.getElementById(where || 'status');
    document.getElementById('status').innerHTML = ''; document.getElementById('impStatus').innerHTML = '';
    statusEl.appendChild(document.createTextNode(msg));
    if (undo) {
      var b = el('button', { class: 'btn-quiet btn', type: 'button' }, 'Undo');
      b.onclick = function () { state = undoState; undoState = null; renderInputs(); update(); setStatus('Restored.', false, where); };
      statusEl.appendChild(document.createTextNode(' ')); statusEl.appendChild(b);
    }
  }
  document.getElementById('clearAll').onclick = function () { undoState = JSON.parse(JSON.stringify(state)); state = blank(); renderInputs(); update(); setStatus('Started empty.', true); };
  document.getElementById('stPerson').onchange = function () { renderStatement(DiobaEngine.compute(state)); };
  document.getElementById('stMonth').onchange = function () { renderStatement(DiobaEngine.compute(state)); };
  document.getElementById('print').onclick = function () { window.print(); };
  document.getElementById('csv').onclick = csv;

  // Importing a sales report: read and added up in this browser only (csv.js), never uploaded or stored.
  var CSV = window.DiobaCsv, imp = null, MAX_FILE = 5 * 1024 * 1024;
  var impPanel = document.getElementById('importPanel'), impApply = document.getElementById('impApply');
  function ymLabel(k) { return MONTHS[+k.slice(5, 7) - 1] + ' ' + k.slice(0, 4); }
  function closeImport() { imp = null; impPanel.hidden = true; document.getElementById('impPreview').innerHTML = ''; }
  function impOptions() {
    var o = { date_col: +document.getElementById('impDate').value, amount_col: +document.getElementById('impAmount').value,
              filter_col: null, filter_value: '', date_format: document.getElementById('impFormat').value };
    var rate = parseFloat(document.getElementById('impRate').value), cut = parseFloat(document.getElementById('impCut').value);
    o.rate = rate > 0 ? rate : 1;
    o.cut = cut > 0 ? Math.min(cut, 100) : 0;
    if (o.date_format === 'auto') o.date_format = CSV.detectFormat(imp.parsed.rows.map(function (r) { return r[o.date_col]; }));
    return o;
  }
  function impPreview() {
    var box = document.getElementById('impPreview'), err = document.getElementById('impError');
    box.innerHTML = ''; err.textContent = ''; err.classList.remove('note'); impApply.disabled = true; imp.result = null;
    var o = impOptions();
    if (o.date_col === o.amount_col) { err.textContent = 'The date and amount columns must be different.'; return; }
    var t = CSV.totals(imp.parsed, o);
    if (!t.months.length) { err.textContent = 'No row has both a date and an amount in these columns. Pick other columns.'; return; }
    imp.result = t; impApply.disabled = false;
    var table = el('table'), head = el('tr');
    ['Month', 'Rows', 'Revenue'].forEach(function (h, i) { head.appendChild(el('th', i ? { class: 'num' } : {}, h)); });
    table.appendChild(head);
    t.months.forEach(function (m) {
      var tr = el('tr');
      tr.appendChild(el('td', {}, ymLabel(m.month))); tr.appendChild(el('td', { class: 'num' }, String(m.rows)));
      tr.appendChild(el('td', { class: 'num' }, money(m.cents / 100))); table.appendChild(tr);
    });
    var total = el('tr');
    total.appendChild(el('th', {}, 'Total')); total.appendChild(el('th', { class: 'num' }, String(t.used))); total.appendChild(el('th', { class: 'num' }, money(t.total / 100)));
    table.appendChild(total);
    box.appendChild(table);
    if (t.skipped) err.classList.add('note'), err.textContent =t.skipped + (t.skipped === 1 ? ' row was' : ' rows were') + ' left out: no date or amount in the chosen columns (often total or blank lines).';
  }
  document.getElementById('importCsv').onclick = function () { document.getElementById('csvFile').click(); };
  document.getElementById('csvFile').onchange = function (e) {
    var file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    closeImport();
    if (file.size > MAX_FILE) { setStatus('That file is larger than 5 MB. Export a shorter period.', false, 'impStatus'); return; }
    var reader = new FileReader();
    reader.onload = function () {
      var parsed;
      try { parsed = CSV.parse(CSV.decode(new Uint8Array(reader.result))); }
      catch (err) { setStatus(err.message || 'That file couldn\'t be read as a CSV.', false, 'impStatus'); return; }
      imp = { name: file.name, parsed: parsed };
      var g = CSV.guess(parsed);
      ['impDate', 'impAmount'].forEach(function (id) {
        var sel = document.getElementById(id); sel.innerHTML = '';
        parsed.header.forEach(function (h, i) { sel.appendChild(el('option', { value: i }, h)); });
      });
      document.getElementById('impDate').value = String(g.date_col);
      document.getElementById('impAmount').value = String(g.amount_col);
      document.getElementById('impFormat').value = 'auto';
      document.getElementById('impRate').value = '1'; document.getElementById('impCut').value = '0';
      document.getElementById('impTitle').textContent = file.name + ': ' + parsed.rows.length + ' row' + (parsed.rows.length === 1 ? '' : 's') + '. Check the columns and the months below.';
      setStatus('', false, 'impStatus');
      impPanel.hidden = false;
      impPreview();
      document.getElementById('impDate').focus();
    };
    reader.onerror = function () { setStatus('That file couldn\'t be read.', false, 'impStatus'); };
    reader.readAsArrayBuffer(file);
  };
  ['impDate', 'impAmount', 'impFormat'].forEach(function (id) { document.getElementById(id).onchange = impPreview; });
  ['impRate', 'impCut'].forEach(function (id) { document.getElementById(id).oninput = impPreview; });
  document.getElementById('impCancel').onclick = function () { closeImport(); setStatus('Import cancelled. Nothing changed.', false, 'impStatus'); };
  impApply.onclick = function () {
    if (!imp || !imp.result) return;
    var r = CSV.toRevenue(imp.result.months), name = imp.name, n = r.revenue.length;
    var negative = r.revenue.filter(function (v) { return v < 0; }).length;
    undoState = JSON.parse(JSON.stringify(state));
    state.startMonth = r.startMonth;
    state.revenue = r.revenue.map(function (v) { return v > 0 ? v : 0; });
    closeImport(); renderInputs(); update();
    setStatus('Imported ' + n + ' month' + (n === 1 ? '' : 's') + ' from ' + name + '.' + (negative ? ' ' + negative + ' month' + (negative === 1 ? ' was' : 's were') + ' below zero (refunds) and set to 0.' : ''), true, 'impStatus');
  };

  state = load();
  renderInputs();
  update();
})();
