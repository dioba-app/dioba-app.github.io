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

/* Reading the file, dates, amounts and monthly totals: shared with the free calculator (calculator/csv.js). */
let Csv;
try { Csv = require('./csv'); } catch (e) { Csv = require('../../calculator/csv'); }
const { decode, parse, monthOf, amountOf, detectFormat, guess, totals } = Csv;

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
