'use strict';
/*
 * The history of every change: who changed what, and when, so a studio can answer "why did my payout change?".
 * Entries are only added, never edited. They go when the studio deletes everything.
 */
const { now } = require('./db');

function add(db, studioId, gameId, who, what, detail = '') {
  db.prepare('INSERT INTO history (studio_id, game_id, at, who, what, detail) VALUES (?, ?, ?, ?, ?, ?)')
    .run(studioId, gameId == null ? null : Number(gameId), now(), String(who || 'Dioba').slice(0, 254), String(what).slice(0, 200), String(detail || '').slice(0, 2000));
}

/** Newest first. With a game: that game's entries and the studio-wide ones. */
function list(db, studioId, { gameId = null, limit = 200, before = null } = {}) {
  const where = ['studio_id = ?'], args = [studioId];
  if (gameId != null) { where.push('(game_id = ? OR game_id IS NULL)'); args.push(Number(gameId)); }
  if (before) { where.push('id < ?'); args.push(Number(before)); }
  return db.prepare('SELECT * FROM history WHERE ' + where.join(' AND ') + ' ORDER BY id DESC LIMIT ?').all(...args, Math.min(500, limit));
}

module.exports = { add, list };
