'use strict';
/*
 * Monthly revenue a game actually brought in: its Steam net sales (USD), less Steam's cut, times the exchange
 * rate, plus its itch.io and Epic sales (synced or imported, lib/stores.js) less each store's cut, plus imported
 * store reports and other stores typed by hand, unless the studio typed the amount that reached the bank.
 * Amounts in the studio's currency are whole cents.
 */
const stores = require('./stores');

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * A typed number: 1250.5, 1,250.50, 1.250,50, 1 250,50 and 0,30 all work. Empty = null.
 * One separator is a decimal point (12,5 and 1,085 as a rate), except in money, where one followed by exactly
 * three digits groups thousands (1.250 and 1,250 are both 1250).
 */
function num(v, { min = -Infinity, max = Infinity, money = false } = {}) {
  let s = String(v == null ? '' : v).trim().replace(/[\s '’]/g, '').replace(/^[€$£]|[€$£]$/g, '');
  if (s === '') return null;
  const neg = s.startsWith('-');
  if (neg) s = s.slice(1);
  const dot = s.lastIndexOf('.'), comma = s.lastIndexOf(',');
  if (dot >= 0 && comma >= 0) s = dot > comma ? s.replace(/,/g, '') : s.replace(/\./g, '').replace(',', '.');   // the last one is the decimal point
  else if (dot >= 0 || comma >= 0) {
    const parts = s.split(dot >= 0 ? '.' : ',');
    const groups = parts.slice(1).every((p) => /^\d{3}$/.test(p));
    const thousands = groups && (parts.length > 2 || (money && /^[1-9]\d{0,2}$/.test(parts[0])));
    s = thousands ? parts.join('') : parts.length > 2 ? 'x' : parts.join('.');
  }
  const n = /^\d*\.?\d+$/.test(s) ? Number(s) * (neg ? -1 : 1) : NaN;
  if (!Number.isFinite(n) || n < min || n > max) throw new Error('"' + String(v).slice(0, 20) + '" is not a valid number here.');
  return n;
}
const cents = (v) => { const n = num(v, { min: -1e10, max: 1e10, money: true }); return n == null ? null : Math.round(n * 100); };

function currency(db, studioId) {
  db.prepare('INSERT OR IGNORE INTO studio_settings (studio_id) VALUES (?)').run(studioId);
  return db.prepare('SELECT currency FROM studio_settings WHERE studio_id = ?').get(studioId).currency;
}

/** A game's settings plus the studio's currency. */
function settings(db, game) {
  return Object.assign({}, game, { currency: currency(db, game.studio_id) });
}

function appList(s) { return String(s || '').split(/[\s,;]+/).filter(Boolean); }

/** Saves a game's revenue settings (and the studio's currency). Returns a list of what changed, for the history. */
function saveSettings(db, game, f) {
  const cur = settings(db, game);
  const start = String(f.start_month || '').trim();
  if (start && !MONTH.test(start)) throw new Error('First month must look like 2026-01.');
  const apps = appList(f.apps);
  if (apps.some((a) => !/^\d{1,10}$/.test(a))) throw new Error('Steam app IDs are numbers, separated by commas.');
  const next = {
    currency: (String(f.currency || '').trim() || cur.currency).slice(0, 4),
    steam_cut_pct: num(f.steam_cut_pct, { min: 0, max: 100 }) ?? cur.steam_cut_pct,
    usd_rate: num(f.usd_rate, { min: 0.0001, max: 100000 }) ?? cur.usd_rate,
    start_month: start, apps: apps.join(', ')
  };
  db.prepare('UPDATE studio_settings SET currency = ? WHERE studio_id = ?').run(next.currency, game.studio_id);
  db.prepare('UPDATE games SET steam_cut_pct = ?, usd_rate = ?, start_month = ?, apps = ? WHERE id = ? AND studio_id = ?')
    .run(next.steam_cut_pct, next.usd_rate, next.start_month, next.apps, game.id, game.studio_id);
  const changed = Object.keys(next).filter((k) => String(cur[k]) !== String(next[k])).map((k) => k + ': ' + (cur[k] === '' ? '(empty)' : cur[k]) + ' → ' + (next[k] === '' ? '(empty)' : next[k]));
  return changed.concat(saveCuts(db, game, f));
}

/** Saves the itch.io and Epic cuts a form sent (a store's field left out keeps its cut). Returns what changed. */
function saveCuts(db, game, f) {
  const out = [], next = {};
  for (const s of stores.OTHER) {                 // check every field first, so a bad one saves nothing
    const col = stores.STORES[s].cutCol;
    if (f[col] === undefined) continue;
    let v;
    try { v = num(f[col], { min: 0, max: 100 }); } catch (e) { v = null; }
    if (v == null) throw new Error(stores.label(s) + '\'s cut must be a number from 0 to 100.');
    next[s] = v;
  }
  for (const s of Object.keys(next)) {
    const col = stores.STORES[s].cutCol, v = next[s];
    if (Number(game[col]) === v) continue;
    db.prepare('UPDATE games SET ' + col + ' = ? WHERE id = ? AND studio_id = ?').run(v, game.id, game.studio_id);
    out.push(stores.label(s) + '\'s cut %: ' + (game[col] == null ? stores.STORES[s].defaultCut : game[col]) + ' → ' + v);
  }
  return out;
}

/** Saves one month's corrections. Returns a description of the change, or '' if nothing changed. */
function saveMonth(db, game, month, f) {
  if (!MONTH.test(String(month))) throw new Error('Unknown month.');
  const before = db.prepare('SELECT * FROM revenue_months WHERE game_id = ? AND month = ?').get(game.id, month) || {};
  // A field the form didn't send (e.g. Steam's cut when Steam isn't connected) keeps what the month had
  const keep = (k, fn, col) => (f[k] === undefined ? (before[col] ?? (col === 'other_cents' ? 0 : null)) : fn(f[k]));
  const next = { steam_cut_pct: keep('steam_cut_pct', (v) => num(v, { min: 0, max: 100 }), 'steam_cut_pct'),
    usd_rate: keep('usd_rate', (v) => num(v, { min: 0.0001, max: 100000 }), 'usd_rate'),
    other_cents: keep('other', (v) => cents(v) ?? 0, 'other_cents'), override_cents: keep('override', (v) => cents(v), 'override_cents') };
  db.prepare(`INSERT INTO revenue_months (game_id, studio_id, month, steam_cut_pct, usd_rate, other_cents, override_cents) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(game_id, month) DO UPDATE SET steam_cut_pct = excluded.steam_cut_pct, usd_rate = excluded.usd_rate,
    other_cents = excluded.other_cents, override_cents = excluded.override_cents`).run(
    game.id, game.studio_id, month, next.steam_cut_pct, next.usd_rate, next.other_cents, next.override_cents);
  const show = (k, v) => v == null ? 'default' : /cents/.test(k) ? (v / 100).toFixed(2) : String(v);
  const label = { steam_cut_pct: 'Steam\'s cut %', usd_rate: 'rate', other_cents: 'other stores', override_cents: 'actually received' };
  return Object.keys(next).filter((k) => (before[k] ?? (k === 'other_cents' ? 0 : null)) !== next[k])
    .map((k) => label[k] + ' ' + show(k, before[k] ?? (k === 'other_cents' ? 0 : null)) + ' → ' + show(k, next[k])).join(', ');
}

/** Sets what a month actually brought in (the "Add a month by hand" form). Keeps the month's other corrections. */
function addMonth(db, game, month, amount) {
  month = String(month || '').trim();
  if (!MONTH.test(month)) throw new Error('Pick a month, e.g. 2026-08.');
  if (month > new Date().toISOString().slice(0, 7)) throw new Error('That month hasn\'t happened yet.');
  const c = cents(amount);
  if (c == null) throw new Error('Type the amount received that month.');
  if (c < 0) throw new Error('The amount can\'t be negative.');
  const before = db.prepare('SELECT override_cents FROM revenue_months WHERE game_id = ? AND month = ?').get(game.id, month);
  db.prepare(`INSERT INTO revenue_months (game_id, studio_id, month, override_cents) VALUES (?,?,?,?)
    ON CONFLICT(game_id, month) DO UPDATE SET override_cents = excluded.override_cents`).run(game.id, game.studio_id, month, c);
  return (before && before.override_cents != null ? (before.override_cents / 100).toFixed(2) + ' → ' : '') + (c / 100).toFixed(2);
}

function monthRange(from, to) {
  const out = [];
  let y = +from.slice(0, 4), m = +from.slice(5, 7);
  const ey = +to.slice(0, 4), em = +to.slice(5, 7);
  while ((y < ey || (y === ey && m <= em)) && out.length < 1200) {
    out.push(y + '-' + String(m).padStart(2, '0'));
    if (++m > 12) { m = 1; y++; }
  }
  return out;
}

/** Revenue rows from the first month (or the game's start month) to the latest month with data. */
function rows(db, game) {
  const s = settings(db, game);
  const apps = appList(s.apps);
  const steamRows = db.prepare(`SELECT substr(date, 1, 7) AS month, SUM(net_usd4) AS net FROM sales WHERE studio_id = ?
    ${apps.length ? 'AND appid IN (' + apps.map(() => '?').join(',') + ')' : ''} GROUP BY month`).all(game.studio_id, ...apps);
  const steam = Object.fromEntries(steamRows.map((r) => [r.month, Number(r.net) / 10000]));
  const typed = Object.fromEntries(db.prepare('SELECT * FROM revenue_months WHERE game_id = ?').all(game.id).map((r) => [r.month, r]));
  const imported = Object.fromEntries(db.prepare(`SELECT m.month, SUM(m.cents) AS cents FROM import_months m JOIN imports i ON i.id = m.import_id
    WHERE i.game_id = ? GROUP BY m.month`).all(game.id).map((r) => [r.month, Number(r.cents)]));
  const store = storeMonths(db, game, s);
  const months = Object.keys(steam).concat(Object.keys(imported), Object.keys(store), Object.keys(typed).filter((m) => typed[m].other_cents || typed[m].override_cents != null)).sort();
  if (!months.length) return [];
  const first = s.start_month || months[0];
  const last = months[months.length - 1];
  if (last < first) return [];
  return monthRange(first, last).map((month) => {
    const t = typed[month] || {};
    const cut = t.steam_cut_pct ?? s.steam_cut_pct;
    const rate = t.usd_rate ?? s.usd_rate;
    const steamUsd = steam[month] || 0;
    const steamPayoutCents = Math.round(steamUsd * (1 - cut / 100) * rate * 100);
    const other = t.other_cents || 0;
    const importCents = imported[month] || 0;
    const override = t.override_cents ?? null;
    const st = store[month] ? storeCents(store[month], rate, game) : { itch: 0, epic: 0 };
    return {
      month, steamUsd, cut, rate, cutIsDefault: t.steam_cut_pct == null, rateIsDefault: t.usd_rate == null,
      steamPayoutCents, importCents, itchCents: st.itch, epicCents: st.epic, otherCents: other, overrideCents: override,
      receivedCents: override != null ? override : steamPayoutCents + importCents + st.itch + st.epic + other
    };
  });
}

/* ---------- itch.io and Epic ---------- */

/**
 * A game's itch.io and Epic net sales per month, only in currencies Dioba can turn into the studio's currency:
 * USD (with the month's rate, like Steam) and the studio's own currency (as it is). Others are left out (storeSkipped).
 */
function storeMonths(db, game, s) {
  const own = stores.isoCurrency(s.currency);
  const out = {};
  for (const [month, byStore] of Object.entries(stores.monthlyNet(db, game))) {
    for (const [store, byCur] of Object.entries(byStore)) {
      for (const [cur, net4] of Object.entries(byCur)) {
        if (cur !== 'USD' && cur !== own) continue;
        const m = out[month] = out[month] || {};
        const t = m[store] = m[store] || { usd4: 0, own4: 0 };
        if (cur === 'USD') t.usd4 += net4; else t.own4 += net4;
      }
    }
  }
  return out;
}

/** One month's itch.io and Epic revenue in the studio's currency, in cents, after each store's cut. */
function storeCents(month, rate, game) {
  const out = { itch: 0, epic: 0 };
  for (const s of stores.OTHER) {
    const t = month[s];
    if (!t) continue;
    const keep = 1 - stores.cutOf(game, s) / 100;
    out[s] = Math.round((t.usd4 * rate + t.own4) * keep / 100);   // net4 is 1/10,000ths: / 100 gives cents
  }
  return out;
}

/** itch.io and Epic sales left out of a game's revenue because of their currency: [{ store, currency, net4 }]. */
function storeSkipped(db, game) {
  const own = stores.isoCurrency(currency(db, game.studio_id));
  const sums = {};
  for (const byStore of Object.values(stores.monthlyNet(db, game))) {
    for (const [store, byCur] of Object.entries(byStore)) {
      for (const [cur, net4] of Object.entries(byCur)) {
        if (cur === 'USD' || cur === own) continue;
        const k = store + ' ' + cur;
        sums[k] = sums[k] || { store, currency: cur, net4: 0 };
        sums[k].net4 += net4;
      }
    }
  }
  return Object.values(sums).filter((x) => x.net4 !== 0);
}

/**
 * Months that may be counted twice: the game has synced or imported itch.io / Epic sales and also a generic CSV
 * import (the "Import a sales report" form) whose store name looks like the same store. [{ month, store, importStore }].
 */
function storeOverlap(db, game) {
  const net = stores.monthlyNet(db, game);
  const looks = { itch: /itch/i, epic: /epic/i };
  const out = [];
  for (const r of db.prepare(`SELECT DISTINCT m.month, i.store FROM import_months m JOIN imports i ON i.id = m.import_id
    WHERE i.game_id = ? AND i.studio_id = ? ORDER BY m.month`).all(game.id, game.studio_id)) {
    for (const s of stores.OTHER) if (looks[s].test(r.store) && net[r.month] && net[r.month][s]) out.push({ month: r.month, store: s, importStore: r.store });
  }
  return out;
}

module.exports = { currency, settings, saveSettings, saveCuts, saveMonth, addMonth, rows, storeSkipped, storeOverlap, monthRange, num, appList, MONTH };
