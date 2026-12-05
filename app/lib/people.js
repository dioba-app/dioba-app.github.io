'use strict';
/*
 * The people who can log in to a studio, and what each may do. (Not the same as the team: the team is the people a
 * game pays, who see their statements through a private link.)
 *
 *   owner   the person the studio was made for: everything, including inviting and removing people and deleting
 *           the studio. Exactly one per studio.
 *   editor  revenue, imports, team and deals, statements, Steam, games: everything except people and deleting.
 *   viewer  sees everything except collaborators' private links, and can change nothing (a publisher, an accountant).
 *
 * One login per email address: an address belongs to one studio.
 */
const { now } = require('./db');

const ROLES = { owner: 'Owner', editor: 'Editor', viewer: 'Viewer' };
const MAX_PEOPLE = 10;
const EMAIL = /^[^@\s<>"]{1,64}@[^@\s<>"]{1,255}\.[A-Za-z]{2,}$/;

/** Whether a role may do something: 'change' (edit anything) or 'manage' (people, delete the studio). */
function can(role, what) {
  if (what === 'change') return role === 'owner' || role === 'editor';
  if (what === 'manage') return role === 'owner';
  return false;
}

/** Everyone with a login to the studio, the owner first, with when they last logged in. */
function list(db, studioId) {
  return db.prepare(`SELECT p.*, (SELECT MAX(created_at) FROM sessions WHERE person_id = p.id) AS last_login FROM studio_people p
    WHERE p.studio_id = ? ORDER BY p.role = 'owner' DESC, p.id`).all(studioId);
}

function get(db, studioId, id) {
  return db.prepare('SELECT * FROM studio_people WHERE id = ? AND studio_id = ?').get(Number(id), studioId) || null;
}

function owner(db, studioId) {
  return db.prepare("SELECT * FROM studio_people WHERE studio_id = ? AND role = 'owner' ORDER BY id LIMIT 1").get(studioId) || null;
}

/** Gives someone a login to the studio as an editor or a viewer. Returns the new person. */
function invite(db, studioId, f, invitedBy) {
  const email = String(f.email || '').trim().toLowerCase().slice(0, 254);
  const role = String(f.role || '');
  if (!EMAIL.test(email)) throw new Error('That email address looks wrong.');
  if (role !== 'editor' && role !== 'viewer') throw new Error('Choose Editor or Viewer.');
  if (db.prepare('SELECT 1 FROM studio_people WHERE email = ?').get(email) || db.prepare('SELECT 1 FROM studios WHERE email = ?').get(email)) {
    throw new Error(email + ' already has a Dioba Sync login. Each email address can belong to one studio.');
  }
  if (db.prepare('SELECT COUNT(*) AS n FROM studio_people WHERE studio_id = ?').get(studioId).n >= MAX_PEOPLE) {
    throw new Error('A studio can have up to ' + MAX_PEOPLE + ' people. Remove someone first.');
  }
  const id = Number(db.prepare('INSERT INTO studio_people (studio_id, email, role, invited_by, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(studioId, email, role, String(invitedBy || '').slice(0, 254), now()).lastInsertRowid);
  return get(db, studioId, id);
}

/** Makes someone an editor or a viewer. The owner's role doesn't change here. */
function setRole(db, studioId, id, role) {
  const p = get(db, studioId, id);
  if (!p) throw new Error("That person isn't in this studio any more.");
  if (p.role === 'owner') throw new Error("The owner's role can't be changed.");
  if (role !== 'editor' && role !== 'viewer') throw new Error('Choose Editor or Viewer.');
  db.prepare('UPDATE studio_people SET role = ? WHERE id = ?').run(role, p.id);
  return Object.assign({}, p, { role });
}

/** Takes someone's login away: they're logged out at once and their login links stop working. */
function remove(db, studioId, id) {
  const p = get(db, studioId, id);
  if (!p) throw new Error("That person isn't in this studio any more.");
  if (p.role === 'owner') throw new Error("The owner can't be removed.");
  db.prepare('DELETE FROM sessions WHERE person_id = ?').run(p.id);
  db.prepare('DELETE FROM login_tokens WHERE person_id = ?').run(p.id);
  db.prepare('DELETE FROM studio_people WHERE id = ?').run(p.id);
  return p;
}

module.exports = { ROLES, MAX_PEOPLE, can, list, get, owner, invite, setRole, remove };
