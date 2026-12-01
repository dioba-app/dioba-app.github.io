'use strict';
/*
 * Monthly revenue a studio actually received: Steam's net sales (USD), less Steam's cut, times the
 * exchange rate, plus other stores, unless the studio typed the amount that reached the bank.
 * Amounts in the studio's currency are whole cents.
 */

function settings(db, studioId) {
  db.prepare('INSERT OR IGNORE INTO studio_settings (studio_id) VALUES (?)').run(studioId);
  return db.prepare('SELECT * FROM studio_settings WHERE studio_id = ?').get(studioId);
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

function num(v, { min = -Infinity, max = Infinity } = {}) {
  const s = String(v == null ? '' : v).trim().replace(/\s/g, '');
  if (s === '') return null;
  const n = Number(s.replace(/,(\d{1,2})$/, '.$1').replace(/,/g, ''));
  if (!Number.isFinite(n) || n < min || n > max) throw new Error('"' + String(v).slice(0, 20) + '" is not a valid number here.');
  return n;
}
const cents = (v) => { const n = num(v); return n == null ? null : Math.round(n * 100); };

function saveSettings(db, studioId, f) {
  const cur = settings(db, studioId);
  const start = String(f.start_month || '').trim();
  if (start && !MONTH.test(start)) throw new Error('First month must look like 2026-01.');
  const apps = String(f.apps || '').split(/[\s,;]+/).filter(Boolean);
  if (apps.some((a) => !/^\d{1,10}$/.test(a))) throw new Error('Steam app IDs are numbers, separated by commas.');
  db.prepare('UPDATE studio_settings SET currency = ?, steam_cut_pct = ?, usd_rate = ?, start_month = ?, apps = ? WHERE studio_id = ?').run(
    (String(f.currency || '').trim() || cur.currency).slice(0, 4),
    num(f.steam_cut_pct, { min: 0, max: 100 }) ?? cur.steam_cut_pct,
    num(f.usd_rate, { min: 0.0001, max: 100000 }) ?? cur.usd_rate,
    start, apps.join(', '), studioId);
}

function saveMonth(db, studioId, month, f) {
  if (!MONTH.test(String(month))) throw new Error('Unknown month.');
  db.prepare(`INSERT INTO revenue_months (studio_id, month, steam_cut_pct, usd_rate, other_cents, override_cents) VALUES (?,?,?,?,?,?)
    ON CONFLICT(studio_id, month) DO UPDATE SET steam_cut_pct = excluded.steam_cut_pct, usd_rate = excluded.usd_rate,
    other_cents = excluded.other_cents, override_cents = excluded.override_cents`).run(
    studioId, month, num(f.steam_cut_pct, { min: 0, max: 100 }), num(f.usd_rate, { min: 0.0001, max: 100000 }),
    cents(f.other) ?? 0, cents(f.override));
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

/** Revenue rows from the first month (or the studio's start month) to the latest month with data. */
function rows(db, studioId) {
  const s = settings(db, studioId);
  const apps = s.apps.split(/[\s,;]+/).filter(Boolean);
  const steamRows = db.prepare(`SELECT substr(date, 1, 7) AS month, SUM(net_usd4) AS net FROM sales WHERE studio_id = ?
    ${apps.length ? 'AND appid IN (' + apps.map(() => '?').join(',') + ')' : ''} GROUP BY month`).all(studioId, ...apps);
  const steam = Object.fromEntries(steamRows.map((r) => [r.month, Number(r.net) / 10000]));
  const typed = Object.fromEntries(db.prepare('SELECT * FROM revenue_months WHERE studio_id = ?').all(studioId).map((r) => [r.month, r]));
  const months = Object.keys(steam).concat(Object.keys(typed).filter((m) => typed[m].other_cents || typed[m].override_cents != null)).sort();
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
    const override = t.override_cents ?? null;
    return {
      month, steamUsd, cut, rate, cutIsDefault: t.steam_cut_pct == null, rateIsDefault: t.usd_rate == null,
      steamPayoutCents, otherCents: other, overrideCents: override,
      receivedCents: override != null ? override : steamPayoutCents + other
    };
  });
}

module.exports = { settings, saveSettings, saveMonth, rows, monthRange, num };
