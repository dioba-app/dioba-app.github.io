/*
 * Dioba Sync: pure logic, no Google services.
 * Everything here is plain JavaScript so it runs in Apps Script and in Node (sync/tests).
 * Sheet access lives in Sheet.js, Steam calls in Steam.js, email in Statements.js.
 */

/* ---------- Dates and money ---------- */

/** 'YYYY/MM/DD', 'YYYY-MM-DD' or 'YYYYMMDD' -> 'YYYY-MM-DD' */
function DS_normDate(d) {
  var s = String(d == null ? '' : d).trim();
  var m = s.match(/^(\d{4})[\/-]?(\d{2})[\/-]?(\d{2})$/);
  if (!m) throw new Error('Unexpected date from Steam: ' + s);
  return m[1] + '-' + m[2] + '-' + m[3];
}

function DS_monthOf(d) { return DS_normDate(d).slice(0, 7); }

/** Months from 'YYYY-MM' to 'YYYY-MM', inclusive */
function DS_monthRange(from, to) {
  var out = [], y = Number(from.slice(0, 4)), m = Number(from.slice(5, 7));
  var ey = Number(to.slice(0, 4)), em = Number(to.slice(5, 7));
  var guard = 0;
  while ((y < ey || (y === ey && m <= em)) && guard++ < 1200) {
    out.push(y + '-' + (m < 10 ? '0' : '') + m);
    m++; if (m > 12) { m = 1; y++; }
  }
  return out;
}

function DS_monthLabel(ym) {
  var names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return names[Number(ym.slice(5, 7)) - 1] + ' ' + ym.slice(0, 4);
}

function DS_round2(x) { return Math.round((Number(x) + Number.EPSILON) * 100) / 100; }

function DS_money(n, symbol) {
  var v = DS_round2(n || 0), neg = v < 0; v = Math.abs(v);
  var parts = v.toFixed(2).split('.');
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (neg ? '-' : '') + (symbol || '') + parts.join('.');
}

/** Reads a typed amount like '1,234.56', '1.234,56', '€ 99', '(12.00)' */
function DS_parseAmount(v) {
  if (typeof v === 'number') return v;
  var s = String(v == null ? '' : v).trim();
  if (!s) return 0;
  var neg = /^\(.*\)$/.test(s) || /^-/.test(s.replace(/[^\d.,-]/g, ''));
  s = s.replace(/[^\d.,]/g, '');
  var lastComma = s.lastIndexOf(','), lastDot = s.lastIndexOf('.');
  if (lastComma > -1 && lastDot > -1) {
    if (lastComma > lastDot) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
  } else if (lastComma > -1) {
    s = /,\d{1,2}$/.test(s) && s.split(',').length === 2 ? s.replace(',', '.') : s.replace(/,/g, '');
  }
  var n = parseFloat(s);
  return isFinite(n) ? (neg ? -n : n) : 0;
}

/* ---------- Steam ---------- */

var DS_STEAM_HOST = 'https://partner.steam-api.com/IPartnerFinancialsService/';

function DS_changedDatesUrl(key, highwatermark) {
  return DS_STEAM_HOST + 'GetChangedDatesForPartner/v001/?key=' + encodeURIComponent(key) +
    '&highwatermark=' + encodeURIComponent(String(highwatermark || '0'));
}

function DS_detailedSalesUrl(key, date, highwatermarkId) {
  return DS_STEAM_HOST + 'GetDetailedSales/v001/?key=' + encodeURIComponent(key) +
    '&date=' + encodeURIComponent(date) + '&highwatermark_id=' + encodeURIComponent(String(highwatermarkId || '0'));
}

/** Steam wraps answers in {response: {...}} */
function DS_unwrap(json) { return json && json.response ? json.response : (json || {}); }

/**
 * Which dates have new or recalculated sales.
 * fetchJson(url) returns parsed JSON. Returns {dates: [...], highwatermark: '...'}.
 */
function DS_getChangedDates(fetchJson, key, highwatermark) {
  var r = DS_unwrap(fetchJson(DS_changedDatesUrl(key, highwatermark)));
  return { dates: (r.dates || []).slice(), highwatermark: String(r.result_highwatermark != null ? r.result_highwatermark : (highwatermark || '0')) };
}

/**
 * Every sales record for one date, following Steam's paging:
 * start at highwatermark_id 0, send back max_id, stop when max_id equals what was sent.
 */
function DS_getSalesForDate(fetchJson, key, date) {
  var sent = '0', results = [], apps = {}, packages = {}, pages = 0;
  while (pages++ < 500) {
    var r = DS_unwrap(fetchJson(DS_detailedSalesUrl(key, date, sent)));
    (r.results || []).forEach(function (x) { results.push(x); });
    (r.app_info || []).forEach(function (a) { apps[String(a.appid)] = a.app_name; });
    (r.package_info || []).forEach(function (p) { packages[String(p.packageid)] = p.package_name; });
    var max = r.max_id == null ? sent : String(r.max_id);
    if (max === sent || !(r.results || []).length) break;
    sent = max;
  }
  return { date: date, results: results, apps: apps, packages: packages };
}

var DS_RAW_HEADER = ['Date', 'Month', 'Type', 'App ID', 'Game', 'Package ID', 'Package', 'Country', 'Platform',
  'Currency', 'Net units', 'Gross sales (USD)', 'Returns (USD)', 'Tax (USD)', 'Net sales (USD)'];

/** One sheet row per Steam sales record */
function DS_saleRows(day) {
  var date = DS_normDate(day.date), month = date.slice(0, 7);
  return day.results.map(function (x) {
    var app = String(x.appid || x.primary_appid || '');
    return [date, month, x.line_item_type || '', app, day.apps[app] || '',
      x.packageid ? String(x.packageid) : '', x.packageid ? (day.packages[String(x.packageid)] || '') : '',
      x.country_code || '', x.platform || '', x.currency || '', Number(x.net_units_sold || 0),
      Number(x.gross_sales_usd || 0), Number(x.gross_returns_usd || 0), Number(x.net_tax_usd || 0), Number(x.net_sales_usd || 0)];
  });
}

/** Replace every row of the given dates (Steam restates whole dates), keep the rest, newest last */
function DS_replaceDates(existingRows, newRows, dates) {
  var drop = {};
  dates.forEach(function (d) { drop[DS_normDate(d)] = true; });
  var kept = existingRows.filter(function (r) { return !drop[String(r[0])]; });
  return kept.concat(newRows).sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; });
}

/** App IDs setting -> lookup, empty means every game */
function DS_appFilter(text) {
  var ids = String(text || '').split(/[\s,;]+/).filter(Boolean);
  if (!ids.length) return null;
  var f = {}; ids.forEach(function (i) { f[i] = true; }); return f;
}

/** Net Steam sales in USD per month, for the chosen games */
function DS_steamByMonth(rawRows, filter) {
  var out = {};
  rawRows.forEach(function (r) {
    if (filter && !filter[String(r[3])]) return;
    out[r[1]] = (out[r[1]] || 0) + Number(r[14] || 0);
  });
  Object.keys(out).forEach(function (k) { out[k] = DS_round2(out[k]); });
  return out;
}

/* ---------- Revenue ---------- */

var DS_REVENUE_HEADER = ['Month', 'Steam net sales (USD)', "Steam's cut %", 'Steam payout (USD)', 'Exchange rate',
  'Steam payout', 'Other stores', 'Override', 'Revenue received'];

/**
 * Rebuilds the Revenue rows. Columns the studio types (Steam's cut %, Exchange rate, Override) are kept by month.
 * steam: {month: usd}, other: {month: amount}, previous: earlier rows, settings: {startMonth, steamCut, rate}
 */
function DS_revenueRows(steam, other, previous, settings) {
  var kept = {};
  (previous || []).forEach(function (r) { if (r[0]) kept[String(r[0])] = r; });
  var months = Object.keys(steam).concat(Object.keys(other)).sort();
  // First month: the studio's chosen start (sales before it are left out), else the first month with sales
  var first = /^\d{4}-\d{2}$/.test(String(settings.startMonth || '')) ? String(settings.startMonth) : months[0];
  if (!first || !months.length) return [];
  var last = months[months.length - 1];
  if (last < first) return [];
  return DS_monthRange(first, last).map(function (ym) {
    var k = kept[ym] || [];
    var cut = k[2] !== '' && k[2] != null ? Number(k[2]) : Number(settings.steamCut);
    var rate = k[4] !== '' && k[4] != null ? Number(k[4]) : Number(settings.rate || 1);
    var override = k[7] === '' || k[7] == null ? '' : DS_parseAmount(k[7]);
    var usd = steam[ym] || 0;
    var payoutUsd = DS_round2(usd * (1 - cut / 100));
    var payout = DS_round2(payoutUsd * rate);
    var oth = DS_round2(other[ym] || 0);
    var received = override !== '' ? DS_round2(override) : DS_round2(payout + oth);
    return [ym, usd, cut, payoutUsd, rate, payout, oth, override, received];
  });
}

/** Imports rows [store, month, amount, importedAt] -> {month: total} */
function DS_otherByMonth(importRows) {
  var out = {};
  importRows.forEach(function (r) {
    var ym = String(r[1] || '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(ym)) return;
    out[ym] = DS_round2((out[ym] || 0) + DS_parseAmount(r[2]));
  });
  return out;
}

/* ---------- Team and calculation ---------- */

var DS_TEAM_HEADER = ['Name', 'Role', 'Email', 'Share %', 'Share starts', 'Cap', 'Flat pay', 'Flat pay paid'];
var DS_STARTS = ['From first euro', 'After recoupment'];
var DS_FLAT_WHEN = ['Once, upfront', 'Every month'];

function DS_teamFromRows(rows) {
  return rows.filter(function (r) { return String(r[0] || '').trim(); }).map(function (r) {
    var cap = r[5] === '' || r[5] == null ? null : DS_parseAmount(r[5]);
    var flat = r[6] === '' || r[6] == null ? null : DS_parseAmount(r[6]);
    return {
      name: String(r[0]).trim(), role: String(r[1] || '').trim(), email: String(r[2] || '').trim(),
      share: DS_parseAmount(r[3]) / 100,
      starts: String(r[4] || '').toLowerCase().indexOf('after') === 0 ? 'after' : 'first',
      cap: cap, flat: flat,
      flatWhen: String(r[7] || '').toLowerCase().indexOf('every') === 0 ? 'monthly' : 'once'
    };
  });
}

/** Builds the engine input from the sheet's settings, team and revenue rows */
function DS_engineInput(settings, team, revenueRows) {
  return {
    advance: DS_parseAmount(settings.advance),
    recoupFlat: settings.recoupFlat === true || String(settings.recoupFlat).toUpperCase() === 'TRUE',
    team: team,
    revenue: revenueRows.map(function (r) { return Number(r[8] || 0); })
  };
}

var DS_PAYOUTS_HEADER = ['Month', 'Name', 'Share paid on', 'Rev share', 'Flat pay', 'Total payable', 'Paid', 'Paid on', 'Method'];

/** One row per person per month. Paid, Paid on and Method are kept by month + name. */
function DS_payoutRows(result, months, previous) {
  var kept = {};
  (previous || []).forEach(function (r) { kept[r[0] + '|' + r[1]] = r; });
  var rows = [];
  result.months.forEach(function (m, i) {
    result.team.forEach(function (p, j) {
      var pay = m.payouts[j], k = kept[months[i] + '|' + p.name] || [];
      rows.push([months[i], p.name, pay.base, pay.amount, pay.flat, pay.total, k[6] === true, k[7] || '', k[8] || '']);
    });
  });
  return rows;
}

/* ---------- Statements ---------- */

var DS_STATEMENTS_HEADER = ['Month', 'Name', 'Email', 'Payable', 'Status', 'Sent at', 'Note'];
var DS_STATUSES = ['Draft', 'Approved', 'Sent'];

/** Everything one statement shows, for month index i and person index j */
function DS_statementData(result, months, i, j, settings) {
  var m = result.months[i], p = result.team[j], pay = m.payouts[j];
  var terms = Math.round(p.share * 100) + '% ' + (p.starts === 'after' ? 'after recoupment' : 'from first euro');
  if (p.cap != null) terms += ', capped at ' + DS_money(p.cap, settings.currency);
  return {
    studio: settings.studio || 'Your studio', currency: settings.currency || '€',
    month: months[i], monthLabel: DS_monthLabel(months[i]),
    name: p.name, role: p.role, email: p.email, terms: terms,
    revenue: m.revenue, base: pay.base, amount: pay.amount, flat: pay.flat, total: pay.total,
    paidSoFar: pay.paidSoFar, capLeft: pay.capLeft,
    leftToRecoup: m.leftToRecoup, advance: result.advance, after: p.starts === 'after'
  };
}

function DS_escape(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

/** The statement as an HTML page (also used for the PDF) */
function DS_statementHtml(d) {
  var c = d.currency, e = DS_escape;
  function row(label, value, strong) {
    return '<tr' + (strong ? ' class="pay"' : '') + '><td>' + e(label) + '</td><td class="n">' + e(value) + '</td></tr>';
  }
  var rows = row('Revenue received this month', DS_money(d.revenue, c)) +
    row('Your share is calculated on', DS_money(d.base, c)) +
    (d.flat ? row('Flat pay this month', DS_money(d.flat, c)) : '') +
    row('Payable to you', DS_money(d.total, c), true) +
    row('Paid to you so far', DS_money(d.paidSoFar, c)) +
    (d.capLeft != null ? row('Cap remaining', DS_money(d.capLeft, c)) : '') +
    (d.after && d.leftToRecoup > 0 ? row('Advance still to recoup', DS_money(d.leftToRecoup, c)) : '');
  return '<!doctype html><html><head><meta charset="utf-8"><style>' +
    'body{font:14px/1.55 -apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#1A2740;margin:0;padding:32px;background:#fff}' +
    '.doc{max-width:560px;margin:0 auto}' +
    '.head{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #1A2740;padding-bottom:12px;margin-bottom:12px}' +
    'h1{font-size:18px;margin:0 0 2px}.meta{color:#4A5670;font-size:13px;margin:0}' +
    'table{width:100%;border-collapse:collapse;margin-top:8px}td{padding:9px 0;border-top:1px solid #ECEFF3}' +
    'td.n{text-align:right;font-variant-numeric:tabular-nums}tr.pay td{color:#22797A;font-weight:700;font-size:15px}' +
    '.fine{color:#4A5670;font-size:11px;margin-top:16px}' +
    '</style></head><body><div class="doc"><div class="head"><div><h1>Revenue-share statement</h1><p class="meta">' +
    e(d.monthLabel) + '</p></div><p class="meta" style="text-align:right">' + e(d.studio) + '</p></div>' +
    '<p class="meta">' + e(d.name) + (d.role ? ', ' + e(d.role).toLowerCase() : '') + ', ' + e(d.terms) + '</p>' +
    '<table>' + rows + '</table>' +
    '<p class="fine">Calculated from the revenue and contract settings entered by ' + e(d.studio) +
    '. Made with Dioba Sync (dioba.app). Not legal, tax or financial advice.</p></div></body></html>';
}

/* ---------- CSV import ---------- */

/** RFC 4180 style CSV (quotes, commas, newlines in quotes). Also accepts ; or tab when the first line has them. */
function DS_parseCsv(text) {
  var s = String(text || '').replace(/^﻿/, '');
  var firstLine = s.split(/\r?\n/)[0] || '';
  var sep = ',';
  if ((firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length) sep = ';';
  if ((firstLine.match(/\t/g) || []).length > (firstLine.match(new RegExp(sep === ';' ? ';' : ',', 'g')) || []).length) sep = '\t';
  var rows = [], row = [], cell = '', q = false;
  for (var i = 0; i < s.length; i++) {
    var ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(function (r) { return r.some(function (c) { return String(c).trim() !== ''; }); });
}

/** A date cell in the chosen format -> 'YYYY-MM' (or '' when it can't be read) */
function DS_csvMonth(v, format) {
  var s = String(v || '').trim();
  var m;
  if (format === 'DMY') m = s.match(/^(\d{1,2})[.\/-](\d{1,2})[.\/-](\d{4})/), m = m && [null, m[3], m[2]];
  else if (format === 'MDY') m = s.match(/^(\d{1,2})[.\/-](\d{1,2})[.\/-](\d{4})/), m = m && [null, m[3], m[1]];
  else m = s.match(/^(\d{4})[.\/-]?(\d{1,2})/);
  if (!m) return '';
  var mo = Number(m[2]);
  if (mo < 1 || mo > 12) return '';
  return m[1] + '-' + (mo < 10 ? '0' : '') + mo;
}

/** Totals per month from parsed CSV rows. opts: {dateCol, amountCol, format, header} */
function DS_csvTotals(rows, opts) {
  var out = {}, skipped = 0;
  rows.slice(opts.header ? 1 : 0).forEach(function (r) {
    var ym = DS_csvMonth(r[opts.dateCol], opts.format);
    if (!ym) { skipped++; return; }
    out[ym] = DS_round2((out[ym] || 0) + DS_parseAmount(r[opts.amountCol]));
  });
  return { totals: out, skipped: skipped };
}

/** Replaces this store's months in the Imports rows (re-importing a report never counts twice) */
function DS_mergeImport(importRows, store, totals, stamp) {
  var months = Object.keys(totals);
  var kept = importRows.filter(function (r) { return !(String(r[0]) === store && months.indexOf(String(r[1])) > -1); });
  return kept.concat(months.sort().map(function (ym) { return [store, ym, totals[ym], stamp]; }));
}

/* ---------- Sync queue ---------- */

/**
 * Works through queued dates until time runs out. Steam's highwatermark is only saved
 * once the queue is empty, so a run cut short never skips a date.
 * step(date) downloads and stores one date; hasTime() says whether to keep going.
 * Returns the dates still left.
 */
function DS_drainQueue(queue, step, hasTime) {
  var left = queue.slice();
  while (left.length && hasTime()) { step(left[0]); left.shift(); }
  return left;
}

if (typeof module === 'object' && module.exports) {
  module.exports = {
    DS_normDate: DS_normDate, DS_monthOf: DS_monthOf, DS_monthRange: DS_monthRange, DS_monthLabel: DS_monthLabel,
    DS_money: DS_money, DS_parseAmount: DS_parseAmount, DS_getChangedDates: DS_getChangedDates,
    DS_getSalesForDate: DS_getSalesForDate, DS_saleRows: DS_saleRows, DS_replaceDates: DS_replaceDates,
    DS_appFilter: DS_appFilter, DS_steamByMonth: DS_steamByMonth, DS_revenueRows: DS_revenueRows,
    DS_otherByMonth: DS_otherByMonth, DS_teamFromRows: DS_teamFromRows, DS_engineInput: DS_engineInput,
    DS_payoutRows: DS_payoutRows, DS_statementData: DS_statementData, DS_statementHtml: DS_statementHtml,
    DS_parseCsv: DS_parseCsv, DS_csvMonth: DS_csvMonth, DS_csvTotals: DS_csvTotals, DS_mergeImport: DS_mergeImport,
    DS_drainQueue: DS_drainQueue, DS_changedDatesUrl: DS_changedDatesUrl, DS_detailedSalesUrl: DS_detailedSalesUrl
  };
}
