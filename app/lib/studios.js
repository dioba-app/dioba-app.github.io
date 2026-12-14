'use strict';
/* Studios and their Steam keys. */
const { tx, now } = require('./db');
const { encrypt } = require('./secret');

const EMAIL = /^[^@\s<>"]{1,64}@[^@\s<>"]{1,255}\.[A-Za-z]{2,}$/;

function addStudio(db, name, email) {
  name = String(name || '').trim().slice(0, 80); email = String(email || '').trim().toLowerCase().slice(0, 254);
  if (!name) throw new Error('Give the studio a name.');
  if (!EMAIL.test(email)) throw new Error('That email address looks wrong.');
  if (db.prepare('SELECT 1 FROM studio_people WHERE email = ?').get(email)) throw new Error(email + ' already has a Dioba Sync login.');
  return tx(db, () => {
    const id = Number(db.prepare('INSERT INTO studios (name, email, created_at) VALUES (?, ?, ?)').run(name, email, now()).lastInsertRowid);
    db.prepare("INSERT INTO studio_people (studio_id, email, role, created_at, joined_at) VALUES (?, ?, 'owner', ?, ?)").run(id, email, now(), now());   // its owner
    // Once plans are required (BILLING_REQUIRED=1), new studios need one; until then every studio is a free beta studio
    if (process.env.BILLING_REQUIRED === '1') db.prepare('UPDATE studios SET free = 0 WHERE id = ?').run(id);
    db.prepare("INSERT INTO games (studio_id, name, created_at) VALUES (?, 'My game', ?)").run(id, now());   // every studio starts with one game
    return id;
  });
}

function listStudios(db) {
  return db.prepare(`SELECT st.id, st.name, st.email, k.key_hint, s.last_ok_at, s.last_error,
      (SELECT COUNT(*) FROM sales WHERE studio_id = st.id) AS sales_rows
    FROM studios st LEFT JOIN steam_keys k ON k.studio_id = st.id LEFT JOIN sync_state s ON s.studio_id = st.id ORDER BY st.id`).all();
}

/** Stores the key encrypted. A new key starts the sync over from Steam's first date. */
function setKey(db, secret, studioId, key) {
  key = String(key || '').trim();
  if (!/^[A-Za-z0-9]{16,64}$/.test(key)) throw new Error('That doesn\'t look like a Steam Web API key.');
  if (!db.prepare('SELECT 1 FROM studios WHERE id = ?').get(studioId)) throw new Error('No studio ' + studioId + '.');
  tx(db, () => {
    db.prepare(`INSERT INTO steam_keys (studio_id, key_enc, key_hint, added_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(studio_id) DO UPDATE SET key_enc = excluded.key_enc, key_hint = excluded.key_hint, added_at = excluded.added_at`)
      .run(studioId, encrypt(secret, key, 'studio:' + studioId), key.slice(-4), now());
    db.prepare('DELETE FROM sync_queue WHERE studio_id = ?').run(studioId);
    db.prepare(`INSERT INTO sync_state (studio_id) VALUES (?) ON CONFLICT(studio_id) DO UPDATE SET highwatermark = '0', pending_highwatermark = NULL`).run(studioId);
  });
}

/** Deletes a studio and everything stored for it (the plan's "delete everything" button). */
function deleteStudio(db, studioId) {
  return Number(db.prepare('DELETE FROM studios WHERE id = ?').run(studioId).changes);
}

module.exports = { addStudio, listStudios, setKey, deleteStudio };
