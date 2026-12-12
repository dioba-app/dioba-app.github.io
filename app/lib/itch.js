'use strict';
/*
 * itch.io sales, from the studio's itch.io API key (https://itch.io/docs/api/serverside).
 * itch.io has no per-day sales listing: GET /profile/games only gives each game's lifetime earnings per
 * currency and its purchase count. So the sync saves those totals once a day (itch_snapshots) and a day's
 * sales are the difference from the previous snapshot. The first snapshot is the baseline: everything sold
 * before connecting stays out of the daily numbers (baseline() shows it to the studio instead).
 *
 * fetch(path, key) is passed in, so tests can use a fake itch.io. The key goes in the Authorization header,
 * never in a URL, and no message ever contains it.
 */
const { tx, now } = require('./db');
const stores = require('./stores');

const HOST = 'https://api.itch.io';
const BAD_KEY = 'itch.io didn\'t accept the key. Make a new one at itch.io/user/settings/api-keys and paste it again.';
const BUSY_HOURS = 2;   // a run that crashed counts as finished after this

/** Removes the key from a message, in case anything ever echoes it. */
function scrub(msg, key) {
  let s = String(msg == null ? '' : msg);
  if (key && key.length >= 4) s = s.split(key).join('…');
  return s;
}

/** An itch.io { errors: [...] } answer in plain words. */
function errorWords(errors, key) {
  const list = (Array.isArray(errors) ? errors : [errors]).map((x) => String(x == null ? '' : x).trim()).filter(Boolean);
  if (!list.length || list.some((x) => /invalid key|invalid api key|unauthorized|not authorized/i.test(x))) return BAD_KEY;
  return scrub('itch.io answered: ' + list.join('; '), key).slice(0, 300);
}

/**
 * GET https://api.itch.io + path with the key as a Bearer token; returns the JSON. Retries network errors,
 * 429 and 5xx with backoff (itch.io doesn't document its limits, so be gentle). Throws plain words.
 */
async function fetchJson(path, key, { fetchImpl = globalThis.fetch, retries = 3, sleep = wait } = {}) {
  key = String(key || '').trim();
  // A header can't hold spaces or control characters; fetch's own error would quote the key back
  if (!key || /[^\x21-\x7e]/.test(key)) throw new Error('That doesn\'t look like an itch.io API key.');
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetchImpl(HOST + path, { headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' } });
    } catch (e) {
      if (attempt < retries) { await sleep(2000 * (attempt + 1)); continue; }
      throw new Error('Could not reach itch.io (' + (e && e.code ? String(e.code).slice(0, 40) : 'network error') + ').');
    }
    if ((res.status === 429 || res.status >= 500) && attempt < retries) { await sleep(2000 * (attempt + 1)); continue; }
    let json = null;
    try { json = await res.json(); } catch (e) { /* not JSON: judged by the status below */ }
    if (json && json.errors) throw new Error(errorWords(json.errors, key));
    if (res.status === 401 || res.status === 403) throw new Error(BAD_KEY);
    if (res.status !== 200) throw new Error('itch.io answered HTTP ' + res.status + '.');
    if (!json || typeof json !== 'object') throw new Error('itch.io sent an answer Dioba couldn\'t read.');
    return json;
  }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** A whole number (counts and cents); anything else = 0. */
const whole = (v) => { const n = Number(v || 0); return Number.isFinite(n) ? Math.round(n) : 0; };

/** itch.io's earnings list -> { USD: cents, ... } (a currency listed twice is added up). */
function earningsMap(list) {
  const out = {};
  (Array.isArray(list) ? list : []).forEach((e) => {
    const cur = String(e && e.currency || '').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(cur)) return;
    out[cur] = (out[cur] || 0) + whole(e.amount);
  });
  return out;
}

/** The key owner's games: [{ id: '123', title, earnings: { USD: 5047 }, purchases, downloads }]. */
async function myGames(fetch, key) {
  const json = await fetch('/profile/games', key);
  return (Array.isArray(json && json.games) ? json.games : []).filter((g) => g && g.id != null).map((g) => ({
    id: String(g.id),
    title: String(g.title || '').slice(0, 200),
    earnings: earningsMap(g.earnings),
    purchases: whole(g.purchases_count),
    downloads: whole(g.downloads_count)
  }));
}

/** Checks a key before it is saved: { games: n }. Throws (plain words) if itch.io refuses it. */
async function check(fetch, key) {
  return { games: (await myGames(fetch, key)).length };
}

const defaultFetch = (path, key) => fetchJson(path, key);
const today = () => new Date().toISOString().slice(0, 10);

/**
 * The store_sales rows for one game: one per currency whose earnings changed since `prev` (null = count all of
 * them), money as cents x 100. The purchase difference goes on one row (USD if it changed, else the first);
 * purchases with no money change (a $0 pay-what-you-want sale) get a row of their own so units aren't lost.
 */
function gameRows(game, prev, date) {
  const before = prev ? prev.earnings : {};
  const rows = [];
  for (const cur of Object.keys(game.earnings).sort()) {
    const d = game.earnings[cur] - (before[cur] || 0);
    if (d) rows.push({ currency: cur, d });
  }
  const dUnits = game.purchases - (prev ? prev.purchases : 0);
  if (dUnits && !rows.length) rows.push({ currency: Object.keys(game.earnings).sort()[0] || 'USD', d: 0 });
  const unitRow = rows.find((r) => r.currency === 'USD') || rows[0];
  return rows.map((r) => {
    const u = r === unitRow ? dUnits : 0;
    return {
      date, product_id: game.id, product_name: game.title, currency: r.currency,
      gross_units: Math.max(u, 0), returned_units: Math.max(-u, 0), net_units: u,
      gross4: Math.max(r.d, 0) * 100, returns4: Math.max(-r.d, 0) * 100, net4: r.d * 100
    };
  });
}

/**
 * Syncs one studio's itch.io sales. Options: fetch (default: real itch.io), today ('YYYY-MM-DD', UTC), log.
 * Returns { status: 'ok', games, rows, baseline }. Running it again the same day replaces that day's rows;
 * after a missed day the whole difference lands on the day of the sync.
 */
async function syncItch(db, secret, studioId, opts = {}) {
  const fetch = opts.fetch || defaultFetch;
  const log = opts.log || (() => {});
  const day = opts.today || today();
  const key = stores.getKey(db, secret, studioId, 'itch');
  if (!key) throw new Error('Studio ' + studioId + ' has no itch.io key yet.');
  // The daily timer and "Sync now" must not run at the same time for one studio
  const busySince = new Date(Date.now() - BUSY_HOURS * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const started = db.prepare(`UPDATE store_keys SET running_since = ? WHERE studio_id = ? AND store = 'itch'
    AND (running_since IS NULL OR running_since <= ?)`).run(now(), studioId, busySince);
  if (!started.changes) throw new Error('A sync is already running for this studio.');

  try {
    const games = await myGames(fetch, key);
    const result = tx(db, () => {
      // Baseline = nothing saved before today (re-running the first day stays a baseline)
      const baseline = !db.prepare('SELECT 1 FROM itch_snapshots WHERE studio_id = ? AND taken_on < ? LIMIT 1').get(studioId, day);
      const prevOf = db.prepare(`SELECT earnings, purchases FROM itch_snapshots WHERE studio_id = ? AND itch_game_id = ? AND taken_on < ?
        ORDER BY taken_on DESC LIMIT 1`);
      const save = db.prepare(`INSERT INTO itch_snapshots (studio_id, itch_game_id, taken_on, title, earnings, purchases, downloads)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (studio_id, itch_game_id, taken_on) DO UPDATE SET title = excluded.title,
        earnings = excluded.earnings, purchases = excluded.purchases, downloads = excluded.downloads`);
      const rows = [];
      for (const g of games) {
        const p = prevOf.get(studioId, g.id, day);
        const prev = p ? { earnings: parseEarnings(p.earnings), purchases: Number(p.purchases) } : null;
        // Lifetime earnings can't disappear: a currency missing from the answer is read as unchanged
        if (prev) Object.keys(prev.earnings).forEach((c) => { if (!(c in g.earnings)) g.earnings[c] = prev.earnings[c]; });
        save.run(studioId, g.id, day, g.title, JSON.stringify(g.earnings), g.purchases, g.downloads);
        if (!baseline) rows.push(...gameRows(g, prev, day));
      }
      db.prepare("DELETE FROM store_sales WHERE studio_id = ? AND store = 'itch' AND date = ? AND import_id IS NULL").run(studioId, day);
      const ins = db.prepare(`INSERT INTO store_sales (studio_id, store, date, product_id, product_name, currency,
        gross_units, returned_units, net_units, gross4, returns4, tax4, net4) VALUES (?, 'itch', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`);
      rows.forEach((r) => ins.run(studioId, r.date, r.product_id, r.product_name, r.currency,
        r.gross_units, r.returned_units, r.net_units, r.gross4, r.returns4, r.net4));
      db.prepare("UPDATE store_keys SET last_ok_at = ?, last_error = NULL, running_since = NULL WHERE studio_id = ? AND store = 'itch'").run(now(), studioId);
      return { status: 'ok', games: games.length, rows: rows.length, baseline };
    });
    log(result.baseline ? 'itch.io connected: saved the lifetime totals of ' + result.games + ' game(s) as the starting point.'
      : 'itch.io: ' + result.games + ' game(s) checked, ' + result.rows + ' sales row(s) for ' + day + '.');
    return result;
  } catch (e) {
    const msg = scrub(e && e.message || e, key).slice(0, 300) || 'The itch.io sync failed.';
    db.prepare("UPDATE store_keys SET last_error = ?, running_since = NULL WHERE studio_id = ? AND store = 'itch'").run(msg, studioId);
    throw new Error(msg);
  }
}

function parseEarnings(text) {
  try { const o = JSON.parse(text); return o && typeof o === 'object' ? o : {}; } catch (e) { return {}; }
}

/**
 * "Lifetime earnings before connecting": the first day's totals over all games,
 * { taken_on, earnings: { USD: cents }, purchases }, or null before the first sync.
 */
function baseline(db, studioId) {
  const first = db.prepare('SELECT MIN(taken_on) AS d FROM itch_snapshots WHERE studio_id = ?').get(studioId);
  if (!first || !first.d) return null;
  const out = { taken_on: first.d, earnings: {}, purchases: 0 };
  for (const r of db.prepare('SELECT earnings, purchases FROM itch_snapshots WHERE studio_id = ? AND taken_on = ?').all(studioId, first.d)) {
    Object.entries(parseEarnings(r.earnings)).forEach(([c, n]) => { out.earnings[c] = (out.earnings[c] || 0) + whole(n); });
    out.purchases += Number(r.purchases) || 0;
  }
  return out;
}

/**
 * Syncs every studio with an itch.io key, one after another; a studio that fails doesn't stop the others.
 * Returns [{ studio_id, status: 'ok', games, rows, baseline } | { studio_id, status: 'failed', error }].
 */
async function syncAll(db, secret, opts = {}) {
  const ids = db.prepare("SELECT studio_id FROM store_keys WHERE store = 'itch' ORDER BY studio_id").all().map((r) => r.studio_id);
  const out = [];
  for (const id of ids) {
    const log = opts.log ? (m) => opts.log(m, id) : undefined;
    try { out.push(Object.assign({ studio_id: id }, await syncItch(db, secret, id, Object.assign({}, opts, { log })))); }
    catch (e) { out.push({ studio_id: id, status: 'failed', error: String(e && e.message || e) }); }
  }
  return out;
}

module.exports = { fetchJson, myGames, check, syncItch, baseline, syncAll, gameRows, earningsMap, BAD_KEY, HOST };
