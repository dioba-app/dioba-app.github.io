'use strict';
/*
 * Epic Games Store sales, imported from the report studios download (Developer Portal -> Store Reports -> Sales
 * Reports). Epic has no sales API and doesn't document the report's columns, so:
 *
 * 1. The studio uploads the CSV: it's kept as a draft (for a day).
 * 2. preview() guesses the columns from their names and shows totals, dates and products; the studio can fix the
 *    columns (cols) and preview again.
 * 3. confirm() saves the rows in store_sales (daily, per product and country, before Epic's cut). Importing a file
 *    that covers dates already imported replaces those dates for the same products, so nothing counts twice.
 * Every query is scoped to one studio.
 */
const { tx, now } = require('./db');
const { isoCurrency } = require('./stores');

let Csv;
try { Csv = require('./csv'); } catch (e) { Csv = require('../../calculator/csv'); }
const { decode, parse, amountOf, detectFormat } = Csv;

const MAX_FILE = 5 * 1024 * 1024;
const DRAFT_MS = 86400e3;

/** The columns preview() reads, with the words the studio sees next to each picker. */
const LABELS = {
  date: 'Date', product: 'Product name', productId: 'Product or offer ID', country: 'Country', platform: 'Platform',
  units: 'Units sold', refundUnits: 'Refunded units', gross: 'Gross revenue', refunds: 'Refund amount', tax: 'Tax',
  net: 'Net revenue', currency: 'Currency'
};
const FIELDS = Object.keys(LABELS);

/* ---------- Guessing the columns from their names ---------- */

const norm = (h) => String(h || '').toLowerCase().replace(/[_\-]+/g, ' ').replace(/\s+/g, ' ').trim();
const UNITS = /\b(units?|qty|quantity|copies|count|number of|#)\b/;
const MONEY = /\b(usd|eur|gbp|amount|revenue|value|proceeds|earnings?|payout|money|sum)\b|[$€£]|\([a-z]{3}\)/;
const REFUND = /\b(refunds?|refunded|returns?|returned|chargebacks?)\b/;
const USD = /\busd\b|us\$|\$/;

// Each field: does a (normalised) header fit, and how well (higher wins). Order matters: the more specific fields
// pick first, so "Refund Amount" isn't taken as gross revenue nor "Net Revenue" as revenue.
const RULES = [
  ['date', (n) => /\b(date|day|period|month)\b/.test(n) && !MONEY.test(n) && !UNITS.test(n) ? (/^(date|day|sale date|sales date)$/.test(n) ? 2 : 1) : 0],
  ['productId', (n) => /\b(offer|product|item|catalog|game|title|sku|sandbox)\b.*\bid\b|^(sku|id)$/.test(n) ? (/offer/.test(n) ? 3 : /product|item|catalog|sku/.test(n) ? 2 : 1) : 0],
  ['product', (n) => /\b(offer|product|title|game|item|name)\b/.test(n) && !/\bid\b|type|category|status|kind|country|platform|currency|region/.test(n) && !MONEY.test(n) && !UNITS.test(n)
    ? (/^(offer|product|item|game) name$|^title$/.test(n) ? 3 : /^(product|offer|game)$/.test(n) ? 2 : 1) : 0],
  ['country', (n) => /\b(country|territory|region|market)\b/.test(n) && !MONEY.test(n) ? (/country/.test(n) ? 2 : 1) : 0],
  ['platform', (n) => /\b(platform|os|operating system|device)\b/.test(n) ? 1 : 0],
  ['currency', (n) => /\b(currency|ccy)\b/.test(n) && !/amount|revenue|value|price|proceeds|rate|total/.test(n) ? 1 : 0],
  ['tax', (n) => /\b(tax|taxes|vat|gst)\b/.test(n) && !UNITS.test(n) && !/\b(revenue|proceeds|earnings?|payout)\b/.test(n)
    && !/\b(after|excl\w*|incl\w*|less|of|before|without|minus|w\/o)\s+(sales\s+)?(tax|taxes|vat|gst)\b/.test(n) ? 1 : 0],
  ['refundUnits', (n) => REFUND.test(n) && (UNITS.test(n) || !MONEY.test(n)) ? (UNITS.test(n) ? 2 : 1) : 0],
  ['refunds', (n) => REFUND.test(n) && !UNITS.test(n) ? 1 : 0],
  ['net', (n) => (/\bnet\b/.test(n) && !UNITS.test(n)) || /\b(proceeds|payout|earnings|developer share|your share|developer revenue)\b/.test(n) ? (/\bnet\b/.test(n) ? 2 : 1) : 0],
  ['units', (n) => (UNITS.test(n) || /^(sales|sold|purchases|transactions)$/.test(n)) && !MONEY.test(n) && !REFUND.test(n)
    ? (/sold|gross units/.test(n) ? 3 : /\bnet\b/.test(n) ? 1 : 2) : 0],
  ['gross', (n) => (/\b(gross|revenue|amount|sales|value|total|turnover)\b/.test(n) || MONEY.test(n)) && !UNITS.test(n) && !REFUND.test(n) && !/price|rate/.test(n)
    ? (/gross/.test(n) ? 3 : /revenue|sales/.test(n) ? 2 : 1) : 0]
];

/** { date, product, ... }: each field's column index, or null. A column whose name says USD wins over one that doesn't. */
function guessColumns(header) {
  const names = (header || []).map(norm);
  const used = new Set();
  const cols = {};
  for (const [field, fit] of RULES) {
    let best = null, bestScore = 0;
    names.forEach((n, i) => {
      if (used.has(i)) return;
      const s = fit(n);
      if (!s) return;
      const score = s + (USD.test(n) ? 10 : 0);
      if (score > bestScore) { best = i; bestScore = score; }
    });
    cols[field] = best;
    if (best != null) used.add(best);
  }
  // Amounts in a column named USD are in USD, whatever a currency column says (it then belongs to other columns)
  if (['gross', 'net', 'refunds', 'tax'].some((f) => cols[f] != null && USD.test(names[cols[f]]))) cols.currency = null;
  return Object.fromEntries(FIELDS.map((f) => [f, cols[f] == null ? null : cols[f]]));
}

/** The studio's corrected choice: each field a column index or null. Throws when an index isn't in the file. */
function checkColumns(cols, header) {
  const out = {}, seen = {};
  for (const f of FIELDS) {
    const v = cols[f];
    if (v === null || v === undefined || v === '') { out[f] = null; continue; }
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n >= header.length) throw new Error('Pick a column from the file for "' + LABELS[f] + '".');
    if (seen[n]) throw new Error('"' + header[n] + '" can\'t be both ' + LABELS[seen[n]].toLowerCase() + ' and ' + LABELS[f].toLowerCase() + '.');
    seen[n] = f;
    out[f] = n;
  }
  return out;
}

/* ---------- Dates ---------- */

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, '0');
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
function ymd(y, m, d) {
  y = Number(y); m = Number(m); d = Number(d);
  if (y < 100) y += 2000;
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > lastDay(y, m)) return null;
  return y + '-' + pad(m) + '-' + pad(d);
}

/**
 * A date cell to { date: 'YYYY-MM-DD', monthly } or null. fmt (from the whole column): 'mdy', 'dmy' or 'auto'
 * (then 1/2/2026 is month first, as Epic is a US company, and 1.2.2026 day first). A month alone (2026-08, Aug 2026)
 * is a monthly report's row: dated the 1st.
 */
function dayOf(s, fmt = 'auto') {
  const t = String(s || '').trim();
  let m = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:$|[T\s])/);
  if (m) { const date = ymd(m[1], m[2], m[3]); return date && { date, monthly: false }; }
  m = t.match(/^(\d{4})[-/.](\d{1,2})$/);
  if (m) { const date = ymd(m[1], m[2], 1); return date && { date, monthly: true }; }
  m = t.match(/^(\d{1,2})([/.\-])(\d{1,2})\2(\d{2,4})(?:$|[T\s,])/);
  if (m) {
    const a = +m[1], b = +m[3];
    const f = a > 12 ? 'dmy' : b > 12 ? 'mdy' : fmt !== 'auto' && fmt !== 'ymd' ? fmt : m[2] === '/' ? 'mdy' : 'dmy';
    const date = f === 'mdy' ? ymd(m[4], a, b) : ymd(m[4], b, a);
    return date && { date, monthly: false };
  }
  // "Aug 31, 2026", "31 Aug 2026", "August 2026"
  m = t.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/) || null;
  if (m && MONTHS[m[1].slice(0, 3).toLowerCase()]) { const date = ymd(m[3], MONTHS[m[1].slice(0, 3).toLowerCase()], m[2]); return date && { date, monthly: false }; }
  m = t.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})$/);
  if (m && MONTHS[m[2].slice(0, 3).toLowerCase()]) { const date = ymd(m[3], MONTHS[m[2].slice(0, 3).toLowerCase()], m[1]); return date && { date, monthly: false }; }
  m = t.match(/^([A-Za-z]{3,9})\.?,?\s+(\d{4})$/);
  if (m && MONTHS[m[1].slice(0, 3).toLowerCase()]) { const date = ymd(m[2], MONTHS[m[1].slice(0, 3).toLowerCase()], 1); return date && { date, monthly: true }; }
  return null;
}

/* ---------- Preview ---------- */

const to4 = (n) => Math.round(n * 10000);
const cell = (r, i) => (i == null ? '' : String(r[i] == null ? '' : r[i]).trim());
const money = (r, i) => (i == null || cell(r, i) === '' ? null : amountOf(cell(r, i)));
const units = (r, i) => { const n = money(r, i); return n == null ? 0 : Math.abs(Math.round(n)); };
const textOf = (v) => (Buffer.isBuffer(v) || v instanceof Uint8Array ? decode(v) : String(v == null ? '' : v));

/**
 * Reads a report (bytes, or a draft's text) with the guessed columns or the studio's (cols). Returns
 * { header, cols, rows (store_sales-shaped), first, last, monthly, products: [{ id, name, net4, units }],
 *   totals: { gross4, returns4, tax4, net4, units }, currencies, skipped, warnings }. Units are net units (sold less
 * refunded). Throws a plain message when the date or an amount column is missing (the error carries .header and
 * .cols so the page can still offer the pickers).
 */
function preview(buf, fileName, cols) {
  const parsed = parse(textOf(buf));
  const header = parsed.header;
  const c = cols ? checkColumns(cols, header) : guessColumns(header);
  if (c.date == null || (c.net == null && c.gross == null)) {
    const missing = [c.date == null ? 'the date' : '', c.net == null && c.gross == null ? 'an amount (net or gross revenue)' : ''].filter(Boolean).join(' and ');
    const e = new Error('Dioba couldn\'t find ' + missing + ' column in ' + (fileName ? '"' + fileName + '"' : 'this file') + '. Columns in the file: '
      + header.map((h) => '"' + h + '"').join(', ') + '. Pick the right columns and preview again.');
    e.header = header; e.cols = c;
    throw e;
  }
  const fmt = detectFormat(parsed.rows.map((r) => cell(r, c.date)));
  // When no currency column: a currency named in the amount column's header ("Revenue (EUR)"), else USD
  const amountHead = header[c.net != null ? c.net : c.gross];
  const hm = amountHead.match(/\(([A-Za-z]{3})\)|\b(USD|EUR|GBP|CAD|AUD|JPY|CNY|PLN|SEK|CHF|BRL|KRW)\b/i);
  const headCur = hm ? (hm[1] || hm[2]).toUpperCase() : '';
  const fallbackCur = headCur || 'USD';
  const netUnits = c.units != null && /\bnet\b/.test(norm(header[c.units]));   // "Net Units": refunds already taken off

  const rows = [], byProduct = new Map(), currencies = new Set();
  const totals = { gross4: 0, returns4: 0, tax4: 0, net4: 0, units: 0 };
  let skipped = 0, monthly = false, countryNames = false;
  for (const r of parsed.rows) {
    const d = dayOf(cell(r, c.date), fmt);
    const g = money(r, c.gross), n = money(r, c.net), rf = money(r, c.refunds), tx4 = money(r, c.tax);
    if (!d || (g == null && n == null)) { skipped++; continue; }
    if (d.monthly) monthly = true;
    const returns4 = Math.abs(to4(rf || 0)), tax4 = Math.abs(to4(tx4 || 0));
    let gross4, net4;
    if (n != null && g != null) { gross4 = to4(g); net4 = to4(n); }
    else if (n != null) { net4 = to4(n); gross4 = net4 + returns4 + tax4; }    // only net: gross = net (plus refunds and tax if given)
    else { gross4 = to4(g); net4 = gross4 - returns4 - tax4; }
    const returned = units(r, c.refundUnits);
    const sold = c.units == null ? 0 : units(r, c.units) + (netUnits ? returned : 0);
    const name = (cell(r, c.product) || cell(r, c.productId) || 'Epic').slice(0, 200);
    const id = (cell(r, c.productId) || cell(r, c.product) || 'Epic').slice(0, 200);
    let country = cell(r, c.country);
    if (country && !/^[A-Za-z]{2}$/.test(country)) { countryNames = true; country = ''; }
    const currency = (c.currency != null && isoCurrency(cell(r, c.currency))) || fallbackCur;
    const row = { date: d.date, product_id: id, product_name: name, country: country.toUpperCase(), platform: cell(r, c.platform).slice(0, 40), currency,
      gross_units: sold, returned_units: returned, net_units: sold - returned, gross4, returns4, tax4, net4 };
    rows.push(row);
    currencies.add(currency);
    totals.gross4 += gross4; totals.returns4 += returns4; totals.tax4 += tax4; totals.net4 += net4; totals.units += row.net_units;
    const p = byProduct.get(id) || { id, name, net4: 0, units: 0 };
    p.net4 += net4; p.units += row.net_units;
    byProduct.set(id, p);
  }
  if (!rows.length) {
    const e = new Error('No rows could be read with these columns. Check that the date and amount columns are right.');
    e.header = header; e.cols = c;
    throw e;
  }
  const dates = rows.map((r) => r.date).sort();
  const warnings = [];
  if (monthly) warnings.push('This report is by month, so each month\'s sales are dated the 1st. A report by day shows more on the Finances page.');
  if (skipped) warnings.push(skipped + (skipped === 1 ? ' row was' : ' rows were') + ' left out because the date or amount couldn\'t be read (title and total lines are left out too).');
  if (c.product == null && c.productId == null) warnings.push('No product column was found, so all sales count as one product, "Epic".');
  if (c.currency == null && !headCur) warnings.push('No currency was found in the file, so the amounts are taken as US dollars (Epic pays in USD).');
  if (currencies.size > 1) warnings.push('The amounts are in ' + currencies.size + ' currencies (' + [...currencies].sort().join(', ') + '). Each is kept in its own currency.');
  if (countryNames) warnings.push('The country column has names instead of two-letter codes, so countries were left out.');
  if (c.net == null && c.refunds == null && c.tax == null) warnings.push('Only gross revenue was found: no refunds or tax are taken off.');
  return {
    header, cols: c, rows, first: dates[0], last: dates[dates.length - 1], monthly,
    products: [...byProduct.values()].sort((a, b) => b.net4 - a.net4 || (a.name < b.name ? -1 : 1)),
    totals, currencies: [...currencies].sort(), skipped, warnings
  };
}

/* ---------- Drafts ---------- */

const isoAt = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Keeps an uploaded report for the preview (5 MB at most). Deletes drafts older than a day. Returns its id. */
function createDraft(db, studioId, fileName, buf, nowMs = Date.now()) {
  if (!buf || !buf.length) throw new Error('Choose the CSV file you downloaded from Epic.');
  if (buf.length > MAX_FILE) throw new Error('The file is larger than 5 MB. Download a shorter period from Epic.');
  const text = textOf(buf);
  parse(text);                                         // fails early when it isn't a CSV
  db.prepare('DELETE FROM store_drafts WHERE created_at < ?').run(isoAt(nowMs - DRAFT_MS));
  const name = String(fileName || 'epic-sales.csv').replace(/[\\/]/g, '').slice(-80) || 'epic-sales.csv';
  return Number(db.prepare("INSERT INTO store_drafts (studio_id, store, file_name, content, created_at) VALUES (?, 'epic', ?, ?, ?)")
    .run(studioId, name, text, isoAt(nowMs)).lastInsertRowid);
}

function getDraft(db, studioId, id) {
  return db.prepare("SELECT * FROM store_drafts WHERE id = ? AND studio_id = ? AND store = 'epic'").get(Number(id), studioId) || null;
}

/* ---------- Saving and removing imports ---------- */

/** The last date a file covers: a monthly report covers its last month to the end. */
function coverEnd(p) {
  if (!p.monthly) return p.last;
  const [y, m] = p.last.split('-').map(Number);
  return ymd(y, m, lastDay(y, m));
}

/**
 * Saves a draft's rows (draft: the row from getDraft, or its id). In one transaction: deletes Epic rows of the same
 * products on the dates this file covers (any earlier import), saves the import and its rows, deletes the draft.
 * Returns { id, rows, first, last, net4, replaced }.
 */
function confirm(db, studioId, draft, cols, who) {
  const d = getDraft(db, studioId, draft && typeof draft === 'object' ? draft.id : draft);
  if (!d) throw new Error('That upload isn\'t here any more. Upload the file again.');
  const p = preview(d.content, d.file_name, cols || undefined);
  const last = coverEnd(p);
  return tx(db, () => {
    const del = db.prepare("DELETE FROM store_sales WHERE studio_id = ? AND store = 'epic' AND product_id = ? AND date BETWEEN ? AND ?");
    let replaced = 0;
    for (const prod of p.products) replaced += Number(del.run(studioId, prod.id, p.first, last).changes);
    if (replaced) {
      // Earlier imports keep what's left; one with nothing left goes from the list
      db.prepare(`UPDATE store_imports SET rows_used = (SELECT COUNT(*) FROM store_sales s WHERE s.import_id = store_imports.id),
        first_date = (SELECT MIN(date) FROM store_sales s WHERE s.import_id = store_imports.id),
        last_date = (SELECT MAX(date) FROM store_sales s WHERE s.import_id = store_imports.id) WHERE studio_id = ? AND store = 'epic'`).run(studioId);
      db.prepare("DELETE FROM store_imports WHERE studio_id = ? AND store = 'epic' AND rows_used = 0").run(studioId);
    }
    const id = Number(db.prepare(`INSERT INTO store_imports (studio_id, store, file_name, imported_at, who, rows_used, first_date, last_date)
      VALUES (?, 'epic', ?, ?, ?, ?, ?, ?)`).run(studioId, d.file_name, now(), String(who || '').slice(0, 200), p.rows.length, p.first, last).lastInsertRowid);
    const ins = db.prepare(`INSERT INTO store_sales (studio_id, store, date, product_id, product_name, country, platform, currency,
      gross_units, returned_units, net_units, gross4, returns4, tax4, net4, import_id) VALUES (?, 'epic', ?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const r of p.rows) {
      ins.run(studioId, r.date, r.product_id, r.product_name, r.country, r.platform, r.currency,
        r.gross_units, r.returned_units, r.net_units, r.gross4, r.returns4, r.tax4, r.net4, id);
    }
    db.prepare('DELETE FROM store_drafts WHERE id = ?').run(d.id);
    return { id, rows: p.rows.length, first: p.first, last, net4: p.totals.net4, replaced };
  });
}

/** A studio's Epic imports, newest first, each with the net of the rows it still has. */
function listImports(db, studioId) {
  return db.prepare(`SELECT i.*, COALESCE(SUM(s.net4), 0) AS net4, COUNT(s.id) AS rows FROM store_imports i
    LEFT JOIN store_sales s ON s.import_id = i.id AND s.studio_id = i.studio_id
    WHERE i.studio_id = ? AND i.store = 'epic' GROUP BY i.id ORDER BY i.id DESC`).all(studioId);
}

/** Deletes an import and its rows. Returns the import. */
function removeImport(db, studioId, id) {
  const imp = db.prepare("SELECT * FROM store_imports WHERE id = ? AND studio_id = ? AND store = 'epic'").get(Number(id), studioId);
  if (!imp) throw new Error('That import isn\'t in this studio.');
  tx(db, () => {
    db.prepare('DELETE FROM store_sales WHERE import_id = ? AND studio_id = ?').run(imp.id, studioId);
    db.prepare('DELETE FROM store_imports WHERE id = ?').run(imp.id);
  });
  return imp;
}

module.exports = { guessColumns, checkColumns, dayOf, preview, createDraft, getDraft, confirm, listImports, removeImport, LABELS, FIELDS, MAX_FILE };
