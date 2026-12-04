/*
 * Reading a store's sales report (CSV): finding the columns, reading dates and amounts in any common format, and
 * adding them up per month. Plain JavaScript with no dependencies, shared by:
 *  - the free calculator (calculator/index.html), which runs it in the browser: the file never leaves the device;
 *  - the Dioba Sync web app (app/lib/imports.js), which installs a copy next to its own code.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) { module.exports = api; }
  else { root.DiobaCsv = api; }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const MAX_ROWS = 200000;

  /* ---------- Reading the file ---------- */

  /** Bytes to text: UTF-8 (with or without BOM), UTF-16 (Excel's "Unicode text"), or Latin-1 as a last resort. */
  function decode(buf) {
    if (buf[0] === 0xFF && buf[1] === 0xFE) return new TextDecoder('utf-16le').decode(buf.subarray(2));
    if (buf[0] === 0xFE && buf[1] === 0xFF) return new TextDecoder('utf-16be').decode(buf.subarray(2));
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, ''); }
    catch (e) { return new TextDecoder('latin1').decode(buf); }
  }

  function splitRows(text, delim) {
    const rows = [];
    let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += c;
      } else if (c === '"' && cell === '') q = true;
      else if (c === delim) { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
        if (rows.length > MAX_ROWS) throw new Error('The file has more than ' + MAX_ROWS + ' rows. Export a shorter period.');
      } else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows.map((r) => r.map((x) => x.trim())).filter((r) => r.some((x) => x !== ''));
  }

  /**
   * Parses a CSV (comma, semicolon or tab separated). Reports often start with a few title lines, so the
   * header is the first row with the most common number of columns.
   */
  function parse(text) {
    const firstLines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 20).join('\n');
    const count = (d) => firstLines.split('\n').reduce((a, l) => a + l.split(d).length - 1, 0);
    const delim = [',', ';', '\t'].sort((a, b) => count(b) - count(a))[0];
    const all = splitRows(text, delim);
    const lengths = {};
    all.slice(0, 60).forEach((r) => { if (r.length >= 2) lengths[r.length] = (lengths[r.length] || 0) + 1; });
    const width = Number(Object.keys(lengths).sort((a, b) => lengths[b] - lengths[a] || b - a)[0] || 0);
    if (width < 2) throw new Error('This doesn\'t look like a CSV file with columns.');
    const h = all.findIndex((r) => r.length === width);
    const header = all[h].map((x, i) => x || 'Column ' + (i + 1));
    const rows = all.slice(h + 1).filter((r) => r.length >= Math.min(2, width));
    if (!rows.length) throw new Error('The file has a header but no rows.');
    return { delim, header, rows };
  }

  /* ---------- Dates and amounts ---------- */

  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
  const ym = (y, m) => (m >= 1 && m <= 12 && y >= 1990 && y <= 2100) ? y + '-' + String(m).padStart(2, '0') : null;
  const year = (y) => { y = Number(y); return y < 100 ? 2000 + y : y; };

  /** A date cell to "YYYY-MM", or null. fmt: auto, ymd, dmy, mdy. */
  function monthOf(s, fmt = 'auto') {
    const t = String(s || '').trim();
    let m = t.match(/^(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?(?:$|[T\s])/);
    if (m) return ym(+m[1], +m[2]);
    m = t.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})(?:$|[T\s,])/);
    if (m) {
      const a = +m[1], b = +m[2];
      const f = fmt === 'auto' ? (a > 12 ? 'dmy' : b > 12 ? 'mdy' : m[0].includes('.') ? 'dmy' : 'dmy') : fmt;
      return ym(year(m[3]), f === 'mdy' ? a : b);
    }
    // "Aug 2026", "August 31, 2026", "31 Aug 2026"
    m = t.match(/^(?:\d{1,2}\s+)?([A-Za-z]{3,9})\.?,?\s+(?:\d{1,2},?\s+)?(\d{4})/);
    if (m && MONTHS[m[1].toLowerCase().slice(0, 3)]) return ym(+m[2], MONTHS[m[1].toLowerCase().slice(0, 3)]);
    return null;
  }

  /** Works out dmy or mdy from a whole column: a first part above 12 means day first; a second part above 12, month first. */
  function detectFormat(values) {
    let dmy = 0, mdy = 0, iso = 0;
    for (const v of values.slice(0, 2000)) {
      const t = String(v || '').trim();
      if (/^\d{4}[-/.]\d{1,2}/.test(t)) { iso++; continue; }
      const m = t.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-]\d{2,4}/);
      if (!m) continue;
      if (+m[1] > 12) dmy++;
      if (+m[2] > 12) mdy++;
    }
    if (mdy > dmy) return 'mdy';
    if (dmy > 0) return 'dmy';
    return iso ? 'ymd' : 'auto';
  }

  /** An amount cell to a number: handles 1,234.56 and 1.234,56, currency signs, (negatives) and trailing minus. */
  function amountOf(s) {
    let t = String(s == null ? '' : s).trim();
    if (!t) return null;
    let neg = false;
    if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
    t = t.replace(/[\s '’]/g, '').replace(/[A-Za-z$€£¥₩₹]+/g, '');
    if (/-$/.test(t)) { neg = !neg; t = t.slice(0, -1); }
    if (/^-/.test(t)) { neg = !neg; t = t.slice(1); }
    if (!/^[\d.,]+$/.test(t)) return null;
    const lastDot = t.lastIndexOf('.'), lastComma = t.lastIndexOf(',');
    if (lastDot >= 0 && lastComma >= 0) t = lastDot > lastComma ? t.replace(/,/g, '') : t.replace(/\./g, '').replace(',', '.');
    else if (lastComma >= 0) t = (t.split(',').length === 2 && /,\d{1,2}$/.test(t)) ? t.replace(',', '.') : t.replace(/,/g, '');
    else if (t.split('.').length > 2) t = t.replace(/\./g, '');
    const n = Number(t);
    return Number.isFinite(n) ? (neg ? -n : n) : null;
  }

  /* ---------- Guessing the columns ---------- */

  function guess(parsed) {
    const { header, rows } = parsed;
    const sample = rows.slice(0, 200);
    const share = (i, fn) => sample.filter((r) => fn(r[i]) != null).length / Math.max(1, sample.length);
    const cols = header.map((h, i) => ({ i, h: h.toLowerCase(), dates: share(i, (v) => monthOf(v)), nums: share(i, amountOf) }));
    const dateCol = cols.filter((c) => c.dates >= 0.6).sort((a, b) => (/date|day|month|period/.test(b.h) - /date|day|month|period/.test(a.h)) || b.dates - a.dates)[0];
    const rank = (c) => /net.*(revenue|sales|amount|proceeds|earning|payout)|proceeds|payout|earning|your share|you receive/.test(c.h) ? 3
      : /net/.test(c.h) || /^(revenue|amount)\b/.test(c.h) ? 2 : /amount|revenue|total|sales|gross|price/.test(c.h) ? 1 : 0;
    const amountCol = cols.filter((c) => c.nums >= 0.6 && (!dateCol || c.i !== dateCol.i) && !/units?|qty|quantity|count|id$|^id|country|year/.test(c.h))
      .sort((a, b) => rank(b) - rank(a) || b.i - a.i)[0];
    return {
      date_col: dateCol ? dateCol.i : 0, amount_col: amountCol ? amountCol.i : Math.min(1, header.length - 1),
      date_format: dateCol ? detectFormat(rows.map((r) => r[dateCol.i])) : 'auto', filter_col: '', filter_value: '', currency_note: '', rate: '1', cut: '0'
    };
  }

  /** Monthly totals in the studio's currency (whole cents), after the rate and the store's cut. */
  function totals(parsed, o) {
    const by = {};
    let used = 0, skipped = 0;
    for (const r of parsed.rows) {
      if (o.filter_col != null && String(r[o.filter_col] || '').trim().toLowerCase() !== o.filter_value.toLowerCase()) { skipped++; continue; }
      const month = monthOf(r[o.date_col], o.date_format);
      const amount = amountOf(r[o.amount_col]);
      if (!month || amount == null) { skipped++; continue; }
      const b = by[month] || (by[month] = { month, rows: 0, units: 0 });
      b.rows++; b.units += Math.round(amount * 10000);      // keep sums exact: ten-thousandths of the report's currency
      used++;
    }
    const months = Object.values(by).sort((a, b) => a.month < b.month ? -1 : 1)
      .map((b) => ({ month: b.month, rows: b.rows, cents: Math.round(b.units / 10000 * o.rate * (1 - o.cut / 100) * 100) }));
    return { months, used, skipped, total: months.reduce((a, m) => a + m.cents, 0) };
  }

  /**
   * Monthly totals (from totals()) as the calculator's revenue: the first month, and one amount per month up to the
   * last, with months the report doesn't have set to 0. Amounts are in currency units, not cents.
   */
  function toRevenue(months) {
    if (!months.length) return null;
    const have = {};
    months.forEach((m) => { have[m.month] = m.cents; });
    const first = months[0].month, last = months[months.length - 1].month;
    let y = +first.slice(0, 4), mo = +first.slice(5, 7);
    const revenue = [];
    for (let k = first; k <= last && revenue.length < 600; ) {
      revenue.push(Math.round(have[k] || 0) / 100);
      mo++; if (mo > 12) { mo = 1; y++; }
      k = y + '-' + String(mo).padStart(2, '0');
    }
    return { startMonth: first, revenue };
  }

  return { decode, parse, monthOf, amountOf, detectFormat, guess, totals, toRevenue, MAX_ROWS };
});
