'use strict';
/*
 * One studio's Steam sync:
 *  1. If nothing is queued, ask Steam which dates changed since the saved highwatermark and queue them.
 *  2. Download each queued date (all pages) and replace that date's rows in one transaction.
 *  3. Only when the queue is empty, save Steam's new highwatermark.
 * A run that stops part-way (network, crash, time limit) keeps its queue, so the next run continues
 * where it left off and no date is skipped or counted twice.
 */
const steam = require('./steam');
const { tx, now } = require('./db');
const { decrypt } = require('./secret');

function studioKey(db, secret, studioId) {
  const row = db.prepare('SELECT key_enc FROM steam_keys WHERE studio_id = ?').get(studioId);
  if (!row) return null;
  return decrypt(secret, row.key_enc, 'studio:' + studioId);
}

function state(db, studioId) {
  db.prepare('INSERT OR IGNORE INTO sync_state (studio_id) VALUES (?)').run(studioId);
  return db.prepare('SELECT * FROM sync_state WHERE studio_id = ?').get(studioId);
}

function queued(db, studioId) {
  return db.prepare('SELECT steam_date FROM sync_queue WHERE studio_id = ? ORDER BY steam_date').all(studioId).map((r) => r.steam_date);
}

/**
 * Syncs one studio. Options: fetchJson (default: real Steam), maxDates (stop after this many dates,
 * for long first syncs), log (function). Returns { status, dates, rows, left }.
 */
async function syncStudio(db, secret, studioId, opts = {}) {
  const fetchJson = opts.fetchJson || ((url) => steam.fetchJson(url));
  const log = opts.log || (() => {});
  const maxDates = opts.maxDates || Infinity;
  const key = studioKey(db, secret, studioId);
  if (!key) throw new Error('Studio ' + studioId + ' has no Steam key yet.');
  // The daily timer and the "Sync now" button must not run at the same time for one studio.
  // A run that crashed counts as finished after two hours.
  const busySince = new Date(Date.now() - 2 * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  if (db.prepare("SELECT 1 FROM sync_runs WHERE studio_id = ? AND status = 'running' AND started_at > ?").get(studioId, busySince)) {
    throw new Error('A sync is already running for this studio.');
  }

  const run = db.prepare('INSERT INTO sync_runs (studio_id, started_at) VALUES (?, ?)').run(studioId, now());
  const runId = Number(run.lastInsertRowid);
  let dates = 0, rows = 0;
  try {
    const st = state(db, studioId);
    let queue = queued(db, studioId);
    if (!queue.length) {
      const changed = await steam.changedDates(fetchJson, key, st.highwatermark);
      if (!changed.dates.length) {
        tx(db, () => {
          db.prepare('UPDATE sync_state SET highwatermark = ?, last_ok_at = ?, last_error = NULL WHERE studio_id = ?').run(changed.highwatermark, now(), studioId);
          db.prepare("UPDATE sync_runs SET finished_at = ?, status = 'ok' WHERE id = ?").run(now(), runId);
        });
        log('No new sales data.');
        return { status: 'ok', dates: 0, rows: 0, left: 0 };
      }
      tx(db, () => {
        const add = db.prepare('INSERT OR IGNORE INTO sync_queue (studio_id, steam_date) VALUES (?, ?)');
        changed.dates.forEach((d) => add.run(studioId, d));
        db.prepare('UPDATE sync_state SET pending_highwatermark = ? WHERE studio_id = ?').run(changed.highwatermark, studioId);
      });
      queue = queued(db, studioId);
      log(queue.length + ' date(s) to download.');
    }

    for (const steamDate of queue) {
      if (dates >= maxDates) break;
      const day = await steam.salesForDate(fetchJson, key, steamDate);
      const newRows = steam.saleRows(day);
      const date = steam.normDate(steamDate);
      tx(db, () => {
        db.prepare('DELETE FROM sales WHERE studio_id = ? AND date = ?').run(studioId, date);
        const ins = db.prepare(`INSERT INTO sales (studio_id, date, line_item_type, appid, packageid, country, platform, currency,
          net_units, gross_usd4, returns_usd4, tax_usd4, net_usd4, gross_units, returned_units, activated_units, discount_pct, discount_id, sale_type)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
        newRows.forEach((r) => ins.run(studioId, r.date, r.line_item_type, r.appid, r.packageid, r.country, r.platform, r.currency,
          r.net_units, r.gross_usd4, r.returns_usd4, r.tax_usd4, r.net_usd4, r.gross_units, r.returned_units, r.activated_units,
          r.discount_pct, r.discount_id, r.sale_type));
        const name = db.prepare('INSERT INTO steam_names (studio_id, kind, steam_id, name) VALUES (?,?,?,?) ON CONFLICT DO UPDATE SET name = excluded.name');
        Object.entries(day.apps).forEach(([id, n]) => name.run(studioId, 'app', id, String(n)));
        Object.entries(day.packages).forEach(([id, n]) => name.run(studioId, 'package', id, String(n)));
        const discount = db.prepare('INSERT INTO steam_discounts (studio_id, discount_id, name) VALUES (?,?,?) ON CONFLICT DO UPDATE SET name = excluded.name');
        Object.entries(day.discounts || {}).forEach(([id, n]) => discount.run(studioId, id, String(n)));
        db.prepare('DELETE FROM sync_queue WHERE studio_id = ? AND steam_date = ?').run(studioId, steamDate);
      });
      dates++; rows += newRows.length;
    }

    const left = queued(db, studioId).length;
    tx(db, () => {
      if (!left) {
        db.prepare(`UPDATE sync_state SET highwatermark = COALESCE(pending_highwatermark, highwatermark), pending_highwatermark = NULL,
          last_ok_at = ?, last_error = NULL WHERE studio_id = ?`).run(now(), studioId);
      }
      db.prepare('UPDATE sync_runs SET finished_at = ?, dates = ?, rows = ?, status = ? WHERE id = ?')
        .run(now(), dates, rows, left ? 'partial' : 'ok', runId);
    });
    log(dates + ' date(s) downloaded, ' + rows + ' sales rows' + (left ? ', ' + left + ' date(s) left for the next run' : '') + '.');
    return { status: left ? 'partial' : 'ok', dates, rows, left };
  } catch (e) {
    const msg = String(e && e.message || e).replace(/key=[^&\s]+/gi, 'key=…');   // never store a key in the log
    db.prepare("UPDATE sync_runs SET finished_at = ?, dates = ?, rows = ?, status = 'failed', error = ? WHERE id = ?").run(now(), dates, rows, msg, runId);
    db.prepare('UPDATE sync_state SET last_error = ? WHERE studio_id = ?').run(msg, studioId);
    throw new Error(msg);
  }
}

/** Net Steam sales per month (US dollars), per game, from the stored rows. */
function monthlyReport(db, studioId) {
  const rows = db.prepare(`SELECT substr(s.date, 1, 7) AS month, s.appid, COALESCE(n.name, '') AS game,
      SUM(s.net_units) AS units, SUM(s.net_usd4) AS net_usd4
    FROM sales s LEFT JOIN steam_names n ON n.studio_id = s.studio_id AND n.kind = 'app' AND n.steam_id = s.appid
    WHERE s.studio_id = ? GROUP BY month, s.appid ORDER BY month, s.appid`).all(studioId);
  return rows.map((r) => ({ month: r.month, appid: r.appid, game: r.game, units: Number(r.units), net_usd: Number(r.net_usd4) / 10000 }));
}

module.exports = { syncStudio, monthlyReport, studioKey };
