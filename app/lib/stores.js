'use strict';
/*
 * Stores other than Steam: itch.io (synced daily with the studio's API key, lib/itch.js) and Epic Games Store
 * (no sales API: the studio imports Epic's report, lib/epic.js). Their daily sales are in store_sales; Steam's
 * stay in the sales table, untouched. This module holds what the rest of the app shares: the store list, the
 * encrypted keys, which products belong to which game, and monthly sums for a game's revenue.
 * Every query is scoped to one studio (and a game's queries to its studio too).
 */
const { tx, now } = require('./db');
const { encrypt, decrypt } = require('./secret');

const STORES = {
  steam: { label: 'Steam' },
  itch: { label: 'itch.io', cutCol: 'itch_cut_pct', defaultCut: 10, sync: true },
  epic: { label: 'Epic Games Store', cutCol: 'epic_cut_pct', defaultCut: 0, sync: false }   // 0% of a game's first $1M a year, then 12%
};
const OTHER = ['itch', 'epic'];          // the stores kept in store_sales
const isStore = (s) => OTHER.includes(s);
const label = (s) => (STORES[s] ? STORES[s].label : String(s || ''));

/* ---------- keys (itch.io) ---------- */

/** The context a key's ciphertext is bound to: a Steam key or another studio's key won't decrypt in its place. */
const context = (studioId, store) => 'studio:' + Number(studioId) + ':' + store;

/** Stores a store's API key encrypted (replacing any earlier one) and clears the last error. */
function setKey(db, secret, studioId, store, key) {
  if (!STORES[store] || !STORES[store].sync) throw new Error('Unknown store.');
  key = String(key || '').trim();
  if (!key) throw new Error('Paste the key first.');
  if (!db.prepare('SELECT 1 FROM studios WHERE id = ?').get(studioId)) throw new Error('No studio ' + studioId + '.');
  db.prepare(`INSERT INTO store_keys (studio_id, store, key_enc, key_hint, added_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(studio_id, store) DO UPDATE SET key_enc = excluded.key_enc, key_hint = excluded.key_hint, added_at = excluded.added_at,
    last_error = NULL, running_since = NULL`).run(studioId, store, encrypt(secret, key, context(studioId, store)), key.slice(-4), now());
}

/** The decrypted key, or null when the studio hasn't connected the store. */
function getKey(db, secret, studioId, store) {
  const row = db.prepare('SELECT key_enc FROM store_keys WHERE studio_id = ? AND store = ?').get(studioId, store);
  return row ? decrypt(secret, row.key_enc, context(studioId, store)) : null;
}

/** What may be shown about a key (never the key): { key_hint, added_at, last_ok_at, last_error, running_since }, or null. */
function keyInfo(db, studioId, store) {
  return db.prepare('SELECT key_hint, added_at, last_ok_at, last_error, running_since FROM store_keys WHERE studio_id = ? AND store = ?').get(studioId, store) || null;
}

/** Disconnects a store: deletes its key. Sales already synced stay (deleteData removes them). Returns whether there was one. */
function removeKey(db, studioId, store) {
  return db.prepare('DELETE FROM store_keys WHERE studio_id = ? AND store = ?').run(studioId, store).changes > 0;
}

/** Deletes everything stored from a store for a studio: sales, imports, itch.io snapshots and product choices. */
function deleteData(db, studioId, store) {
  if (!isStore(store)) throw new Error('Unknown store.');
  return tx(db, () => {
    const n = Number(db.prepare('DELETE FROM store_sales WHERE studio_id = ? AND store = ?').run(studioId, store).changes);
    db.prepare('DELETE FROM store_imports WHERE studio_id = ? AND store = ?').run(studioId, store);
    db.prepare('DELETE FROM store_drafts WHERE studio_id = ? AND store = ?').run(studioId, store);
    db.prepare('DELETE FROM game_products WHERE studio_id = ? AND store = ?').run(studioId, store);
    if (store === 'itch') db.prepare('DELETE FROM itch_snapshots WHERE studio_id = ?').run(studioId);
    return n;
  });
}

/** Whether a studio has any sales rows from a store (or from any other store, without one). */
function hasData(db, studioId, store) {
  return store
    ? !!db.prepare('SELECT 1 FROM store_sales WHERE studio_id = ? AND store = ? LIMIT 1').get(studioId, store)
    : !!db.prepare('SELECT 1 FROM store_sales WHERE studio_id = ? LIMIT 1').get(studioId);
}

/* ---------- products and games ---------- */

/** A studio's products seen in a store's sales: [{ id, name }], by name. */
function products(db, studioId, store) {
  return db.prepare(`SELECT product_id AS id, MAX(product_name) AS name FROM store_sales WHERE studio_id = ? AND store = ?
    GROUP BY product_id ORDER BY lower(MAX(product_name)), product_id`).all(studioId, store)
    .map((r) => ({ id: r.id, name: r.name || r.id }));
}

/** Which products count for a game: { itch: [ids] | null, epic: [ids] | null }; null = all of the studio's (like empty Steam app IDs). */
function gameProducts(db, game) {
  const out = { itch: null, epic: null };
  for (const r of db.prepare('SELECT store, product_id FROM game_products WHERE game_id = ? AND studio_id = ? ORDER BY product_id').all(game.id, game.studio_id)) {
    if (!isStore(r.store)) continue;
    (out[r.store] = out[r.store] || []).push(r.product_id);
  }
  return out;
}

/** Sets a game's products for one store (an empty list = all of them). Returns the list saved. */
function setGameProducts(db, game, store, ids) {
  if (!isStore(store)) throw new Error('Unknown store.');
  const list = [...new Set((Array.isArray(ids) ? ids : [ids]).map((x) => String(x == null ? '' : x).trim().slice(0, 200)).filter(Boolean))].slice(0, 200);
  tx(db, () => {
    db.prepare('DELETE FROM game_products WHERE game_id = ? AND studio_id = ? AND store = ?').run(game.id, game.studio_id, store);
    const ins = db.prepare('INSERT INTO game_products (game_id, studio_id, store, product_id) VALUES (?, ?, ?, ?)');
    list.forEach((id) => ins.run(game.id, game.studio_id, store, id));
  });
  return list;
}

/**
 * SQL to AND onto a store_sales query (aliased `alias`) so only a game's products count: { sql, args }. A store without
 * a product list counts all its products. sql is '1' when nothing is filtered.
 */
function productScope(prods, alias = 'ss') {
  const listed = OTHER.filter((s) => prods && Array.isArray(prods[s]) && prods[s].length);
  if (!listed.length) return { sql: '1', args: [] };
  const parts = [alias + '.store NOT IN (' + listed.map(() => '?').join(',') + ')'];
  const args = listed.slice();
  for (const s of listed) {
    parts.push('(' + alias + '.store = ? AND ' + alias + '.product_id IN (' + prods[s].map(() => '?').join(',') + '))');
    args.push(s, ...prods[s]);
  }
  return { sql: '(' + parts.join(' OR ') + ')', args };
}

/* ---------- money ---------- */

/** The studio's currency setting (e.g. "€", "EUR", "$") as an ISO 4217 code, or '' when it can't be told. */
function isoCurrency(cur) {
  const s = String(cur || '').trim();
  const sym = { '€': 'EUR', '$': 'USD', 'US$': 'USD', '£': 'GBP', '¥': 'JPY', 'kr': 'SEK', 'zł': 'PLN', 'Kč': 'CZK', 'CHF': 'CHF', 'C$': 'CAD', 'A$': 'AUD' };
  if (sym[s]) return sym[s];
  return /^[A-Za-z]{3}$/.test(s) ? s.toUpperCase() : '';
}

/**
 * A game's itch.io and Epic net sales per month, per currency, before the stores' cut:
 * { 'YYYY-MM': { itch: { USD: net4, ... }, epic: { USD: net4 } } }. Only the game's products count.
 * revenue.js turns these into the studio's currency with the game's cut and rate.
 */
function monthlyNet(db, game) {
  const scope = productScope(gameProducts(db, game), 'ss');
  const out = {};
  for (const r of db.prepare(`SELECT substr(ss.date, 1, 7) AS month, ss.store, ss.currency, SUM(ss.net4) AS net4 FROM store_sales ss
    WHERE ss.studio_id = ? AND ${scope.sql} GROUP BY month, ss.store, ss.currency ORDER BY month`).all(game.studio_id, ...scope.args)) {
    const m = out[r.month] = out[r.month] || {};
    const s = m[r.store] = m[r.store] || {};
    s[r.currency] = Number(r.net4);
  }
  return out;
}

/** A game's cut for a store, as a percentage 0-100 (the game's setting, else the store's default). */
function cutOf(game, store) {
  const st = STORES[store];
  if (!st || !st.cutCol) return 0;
  const v = Number(game && game[st.cutCol]);
  return Number.isFinite(v) && v >= 0 && v <= 100 && game[st.cutCol] !== null && game[st.cutCol] !== '' ? v : st.defaultCut;
}

module.exports = {
  STORES, OTHER, isStore, label, context, setKey, getKey, keyInfo, removeKey, deleteData, hasData,
  products, gameProducts, setGameProducts, productScope, isoCurrency, monthlyNet, cutOf
};
