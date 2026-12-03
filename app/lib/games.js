'use strict';
/*
 * A studio's games. Each game has its own Steam app IDs, revenue settings, deal, team, imports and statements.
 * Every query is scoped to the studio.
 */
const { now } = require('./db');
const { num } = require('./revenue');

const MAX_GAMES = 20;

function list(db, studioId) {
  return db.prepare('SELECT * FROM games WHERE studio_id = ? ORDER BY id').all(studioId);
}

function get(db, studioId, id) {
  return db.prepare('SELECT * FROM games WHERE studio_id = ? AND id = ?').get(studioId, Number(id)) || null;
}

function cleanName(name) {
  const n = String(name || '').trim().slice(0, 80);
  if (!n) throw new Error('Give the game a name.');
  return n;
}

function add(db, studioId, name) {
  const n = cleanName(name);
  if (db.prepare('SELECT COUNT(*) AS c FROM games WHERE studio_id = ?').get(studioId).c >= MAX_GAMES) throw new Error('A studio can have up to ' + MAX_GAMES + ' games.');
  return Number(db.prepare('INSERT INTO games (studio_id, name, created_at) VALUES (?, ?, ?)').run(studioId, n, now()).lastInsertRowid);
}

function rename(db, game, name) {
  const n = cleanName(name);
  db.prepare('UPDATE games SET name = ? WHERE id = ? AND studio_id = ?').run(n, game.id, game.studio_id);
  return n;
}

/** Saves the deal: the amount recouped first, and whether one-time flat fees are recouped too. Returns what changed. */
function saveDeal(db, game, f) {
  const adv = Math.round((num(f.advance, { min: 0, max: 1e10, money: true }) ?? 0) * 100);
  const flat = f.recoup_flat ? 1 : 0;
  db.prepare('UPDATE games SET advance_cents = ?, recoup_flat = ? WHERE id = ? AND studio_id = ?').run(adv, flat, game.id, game.studio_id);
  const out = [];
  if (adv !== game.advance_cents) out.push('amount to recoup ' + (game.advance_cents / 100).toFixed(2) + ' → ' + (adv / 100).toFixed(2));
  if (flat !== game.recoup_flat) out.push(flat ? 'one-time flat fees now recouped' : 'one-time flat fees no longer recouped');
  return out;
}

/** Deletes a game with its revenue corrections, team, statements and imports. A studio keeps at least one game. */
function remove(db, game) {
  if (db.prepare('SELECT COUNT(*) AS c FROM games WHERE studio_id = ?').get(game.studio_id).c <= 1) throw new Error('A studio needs at least one game. Rename this one instead.');
  return Number(db.prepare('DELETE FROM games WHERE id = ? AND studio_id = ?').run(game.id, game.studio_id).changes);
}

module.exports = { list, get, add, rename, saveDeal, remove, MAX_GAMES };
