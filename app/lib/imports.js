'use strict';
/*
 * Importing a store's sales report (CSV) into a game's revenue: Steam's own report for studios that won't
 * share a key, and itch.io, Epic, console stores or a publisher's statement for everything else.
 *
 * 1. The studio uploads a file: it's kept as a draft (for a day) and shown with guessed columns.
 * 2. The studio picks the date and amount columns (and optionally a filter, a rate and a store cut) and sees
 *    the monthly totals.
 * 3. Import saves only the monthly totals, in the studio's currency. The file itself is then deleted.
 */
const { tx, now } = require('./db');
const { num } = require('./revenue');

const MAX_FILE = 5 * 1024 * 1024;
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
    : /net/.test(c.h) ? 2 : /amount|revenue|total|sales|gross|price/.test(c.h) ? 1 : 0;
  const amountCol = cols.filter((c) => c.nums >= 0.6 && (!dateCol || c.i !== dateCol.i) && !/units?|qty|quantity|count|id$|^id|country|year/.test(c.h))
    .sort((a, b) => rank(b) - rank(a) || b.i - a.i)[0];
  return {
    date_col: dateCol ? dateCol.i : 0, amount_col: amountCol ? amountCol.i : Math.min(1, header.length - 1),
    date_format: dateCol ? detectFormat(rows.map((r) => r[dateCol.i])) : 'auto', filter_col: '', filter_value: '', currency_note: '', rate: '1', cut: '0'
  };
}

/** Reads the column choices from a form. Throws with a message the studio can act on. */
function options(parsed, f) {
  const col = (v, name, optional) => {
    if (optional && (v === '' || v == null)) return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n >= parsed.header.length) throw new Error('Pick the ' + name + ' column.');
    return n;
  };
  const o = {
    date_col: col(f.date_col, 'date'), amount_col: col(f.amount_col, 'amount'), filter_col: col(f.filter_col, 'filter', true),
    filter_value: String(f.filter_value || '').trim().slice(0, 80), date_format: ['ymd', 'dmy', 'mdy'].includes(f.date_format) ? f.date_format : 'auto',
    currency_note: String(f.currency_note || '').trim().slice(0, 8),
    rate: num(f.rate, { min: 0.000001, max: 1e6 }) ?? 1, cut: num(f.cut, { min: 0, max: 100 }) ?? 0
  };
  if (o.date_col === o.amount_col) throw new Error('The date and amount columns must be different.');
  if (o.date_format === 'auto') o.date_format = detectFormat(parsed.rows.map((r) => r[o.date_col]));
  return o;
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

/* ---------- Drafts and saved imports ---------- */

function createDraft(db, game, store, fileName, buf) {
  const s = String(store || '').trim().slice(0, 40);
  if (!s) throw new Error('Say which store the report is from.');
  if (!buf || !buf.length) throw new Error('Choose a CSV file to upload.');
  if (buf.length > MAX_FILE) throw new Error('The file is larger than 5 MB. Export a shorter period.');
  const text = decode(buf);
  parse(text);                                         // fails early with a clear message
  db.prepare('DELETE FROM import_drafts WHERE created_at < ?').run(new Date(Date.now() - 86400e3).toISOString());
  const r = db.prepare('INSERT INTO import_drafts (studio_id, game_id, store, file_name, content, created_at) VALUES (?,?,?,?,?,?)')
    .run(game.studio_id, game.id, s, String(fileName || 'report.csv').replace(/[\\/]/g, '').slice(-80) || 'report.csv', text, now());
  return Number(r.lastInsertRowid);
}

function getDraft(db, game, id) {
  return db.prepare('SELECT * FROM import_drafts WHERE id = ? AND game_id = ? AND studio_id = ?').get(Number(id), game.id, game.studio_id) || null;
}

/** Months of a game that already have an import from the same store. */
function overlap(db, game, store, months) {
  const have = new Set(db.prepare(`SELECT DISTINCT m.month FROM import_months m JOIN imports i ON i.id = m.import_id
    WHERE i.game_id = ? AND lower(i.store) = lower(?)`).all(game.id, store).map((r) => r.month));
  return months.filter((m) => have.has(m));
}

function confirm(db, game, draft, o) {
  const parsed = parse(draft.content);
  const t = totals(parsed, o);
  if (!t.months.length) throw new Error('No rows could be read with these columns.');
  return tx(db, () => {
    const r = db.prepare('INSERT INTO imports (studio_id, game_id, store, file_name, imported_at, rows_used, total_cents, settings) VALUES (?,?,?,?,?,?,?,?)')
      .run(game.studio_id, game.id, draft.store, draft.file_name, now(), t.used, t.total, JSON.stringify(Object.assign({ header: parsed.header }, o)));
    const id = Number(r.lastInsertRowid);
    const ins = db.prepare('INSERT INTO import_months (import_id, month, cents) VALUES (?, ?, ?)');
    for (const m of t.months) ins.run(id, m.month, m.cents);
    db.prepare('DELETE FROM import_drafts WHERE id = ?').run(draft.id);
    return { id, months: t.months, total: t.total };
  });
}

function list(db, game) {
  return db.prepare(`SELECT i.*, MIN(m.month) AS first_month, MAX(m.month) AS last_month FROM imports i LEFT JOIN import_months m ON m.import_id = i.id
    WHERE i.game_id = ? GROUP BY i.id ORDER BY i.id DESC`).all(game.id);
}

function remove(db, game, id) {
  const imp = db.prepare('SELECT * FROM imports WHERE id = ? AND game_id = ? AND studio_id = ?').get(Number(id), game.id, game.studio_id);
  if (!imp) throw new Error('That import isn\'t in this game.');
  db.prepare('DELETE FROM imports WHERE id = ?').run(imp.id);
  return imp;
}

/* ---------- multipart/form-data (the upload form) ---------- */

/** Parses a multipart body into { fields, files: { name: { filename, data } } }. */
function multipart(buf, contentType) {
  const b = String(contentType || '').match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  if (!b) throw new Error('The upload was not a file form.');
  const boundary = Buffer.from('--' + (b[1] || b[2]).trim());
  const fields = {}, files = {};
  let pos = buf.indexOf(boundary);
  while (pos >= 0) {
    const start = pos + boundary.length;
    if (buf.subarray(start, start + 2).toString() === '--') break;
    const next = buf.indexOf(boundary, start);
    if (next < 0) break;
    const part = buf.subarray(start + 2, next - 2);    // skip the CRLF after the boundary and before the next one
    const sep = part.indexOf('\r\n\r\n');
    if (sep >= 0) {
      const head = part.subarray(0, sep).toString('utf8');
      const data = part.subarray(sep + 4);
      const name = (head.match(/name="([^"]*)"/i) || [])[1];
      const filename = (head.match(/filename="([^"]*)"/i) || [])[1];
      if (name != null) {
        if (filename != null) files[name] = { filename, data };
        else fields[name] = data.toString('utf8');
      }
    }
    pos = next;
  }
  return { fields, files };
}

module.exports = { decode, parse, monthOf, amountOf, detectFormat, guess, options, totals, createDraft, getDraft, overlap, confirm, list, remove, multipart, MAX_FILE };
