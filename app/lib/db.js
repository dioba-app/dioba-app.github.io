'use strict';
/* The Dioba Sync database: SQLite through Node's built-in node:sqlite (Node 22.13 or newer). */
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS studios (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS steam_keys (
  studio_id INTEGER PRIMARY KEY REFERENCES studios(id) ON DELETE CASCADE,
  key_enc TEXT NOT NULL,          -- AES-256-GCM, see lib/secret.js
  key_hint TEXT NOT NULL,         -- last 4 characters, to recognise it
  added_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_state (
  studio_id INTEGER PRIMARY KEY REFERENCES studios(id) ON DELETE CASCADE,
  highwatermark TEXT NOT NULL DEFAULT '0',   -- saved only once every queued date is done
  pending_highwatermark TEXT,                -- Steam's new mark while the queue is being worked through
  last_ok_at TEXT,
  last_error TEXT
);
CREATE TABLE IF NOT EXISTS sync_queue (
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  steam_date TEXT NOT NULL,                  -- exactly as Steam sent it
  PRIMARY KEY (studio_id, steam_date)
);
CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  date TEXT NOT NULL,                        -- YYYY-MM-DD, Pacific time, as Steam reports it
  line_item_type TEXT NOT NULL,
  appid TEXT NOT NULL,
  packageid TEXT NOT NULL,
  country TEXT NOT NULL,
  platform TEXT NOT NULL,
  currency TEXT NOT NULL,
  net_units INTEGER NOT NULL,
  gross_usd4 INTEGER NOT NULL,               -- US dollars x 10,000 (Steam's four decimals, exact)
  returns_usd4 INTEGER NOT NULL,
  tax_usd4 INTEGER NOT NULL,
  net_usd4 INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sales_by_date ON sales (studio_id, date);
CREATE TABLE IF NOT EXISTS steam_names (
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('app', 'package')),
  steam_id TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (studio_id, kind, steam_id)
);
CREATE TABLE IF NOT EXISTS sync_runs (
  id INTEGER PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  dates INTEGER NOT NULL DEFAULT 0,
  rows INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'running',    -- running, ok, partial, failed
  error TEXT
);
CREATE TABLE IF NOT EXISTS login_tokens (
  token_hash TEXT PRIMARY KEY,               -- sha256 of the token in the emailed link
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  session_hash TEXT PRIMARY KEY,             -- sha256 of the cookie value
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  csrf TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS studio_settings (
  studio_id INTEGER PRIMARY KEY REFERENCES studios(id) ON DELETE CASCADE,
  currency TEXT NOT NULL DEFAULT '€',
  steam_cut_pct REAL NOT NULL DEFAULT 30,
  usd_rate REAL NOT NULL DEFAULT 1,          -- USD to the studio's currency, unless a month has its own
  start_month TEXT NOT NULL DEFAULT '',      -- YYYY-MM; sales before it are left out
  apps TEXT NOT NULL DEFAULT '',             -- Steam app IDs to include; empty = all
  advance_cents INTEGER NOT NULL DEFAULT 0,  -- amount the studio recoups first, in its currency
  recoup_flat INTEGER NOT NULL DEFAULT 0     -- 1 = one-time flat fees are recouped too
);
CREATE TABLE IF NOT EXISTS revenue_months (
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  month TEXT NOT NULL,                       -- YYYY-MM
  steam_cut_pct REAL,                        -- NULL = the studio's default
  usd_rate REAL,                             -- NULL = the studio's default
  other_cents INTEGER NOT NULL DEFAULT 0,    -- other stores, in the studio's currency
  override_cents INTEGER,                    -- what actually reached the bank; NULL = calculated
  PRIMARY KEY (studio_id, month)
);
CREATE TABLE IF NOT EXISTS team_members (
  id INTEGER PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  share_pct REAL NOT NULL DEFAULT 0,
  starts TEXT NOT NULL DEFAULT 'first' CHECK (starts IN ('first', 'after')),  -- of all revenue, or after recoupment
  cap_cents INTEGER,                         -- NULL = no cap
  flat_cents INTEGER,                        -- NULL = no flat pay
  flat_when TEXT NOT NULL DEFAULT 'once' CHECK (flat_when IN ('once', 'monthly')),
  link_hash TEXT UNIQUE,                     -- sha256 of the private statements link token
  link_enc TEXT,                             -- the same token, encrypted, so the studio can copy the link
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS team_by_studio ON team_members (studio_id);
CREATE TABLE IF NOT EXISTS statements (
  member_id INTEGER NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  month TEXT NOT NULL,                       -- YYYY-MM
  total_cents INTEGER NOT NULL,
  detail TEXT NOT NULL,                      -- JSON: the numbers exactly as sent
  sent_at TEXT NOT NULL,
  sent_to TEXT NOT NULL,
  paid_at TEXT,                              -- YYYY-MM-DD; NULL = not paid yet
  paid_method TEXT,
  PRIMARY KEY (member_id, month)
);
`;

// Columns added after the first release: added to databases that were created before them
const ADDED_COLUMNS = [
  ['studio_settings', 'advance_cents', 'INTEGER NOT NULL DEFAULT 0'],
  ['studio_settings', 'recoup_flat', 'INTEGER NOT NULL DEFAULT 0']
];

const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

function open(file) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  for (const [table, col, type] of ADDED_COLUMNS) {
    if (!db.prepare('PRAGMA table_info(' + table + ')').all().some((c) => c.name === col)) db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + col + ' ' + type);
  }
  return db;
}

/** Runs fn inside a transaction; rolls back if it throws. */
function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

module.exports = { open, tx, now };
