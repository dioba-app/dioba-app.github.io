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
  created_at TEXT NOT NULL,
  is_test INTEGER NOT NULL DEFAULT 0,        -- 1 = a test account made on dioba.app/admin (demos too)
  demo_until TEXT,                           -- a public demo studio (lib/demo.js): deleted after this time
  free INTEGER NOT NULL DEFAULT 1            -- 1 = needs no paid plan (every beta studio); see lib/paddle.js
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
  net_usd4 INTEGER NOT NULL,
  gross_units INTEGER NOT NULL DEFAULT 0,    -- gross_units_sold
  returned_units INTEGER NOT NULL DEFAULT 0, -- gross_units_returned
  activated_units INTEGER NOT NULL DEFAULT 0, -- gross_units_activated (Steam keys)
  discount_pct INTEGER NOT NULL DEFAULT 0,   -- total_discount_percentage, 0-100 (0 = full price)
  discount_id TEXT NOT NULL DEFAULT '',      -- combined_discount_id ('' = none); names in steam_discounts
  sale_type TEXT NOT NULL DEFAULT ''         -- package_sale_type, e.g. "Steam" or "Retail"
);
CREATE INDEX IF NOT EXISTS sales_by_date ON sales (studio_id, date);
CREATE TABLE IF NOT EXISTS steam_discounts (   -- names of Steam's (combined) discounts, e.g. a seasonal sale
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  discount_id TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (studio_id, discount_id)
);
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
CREATE TABLE IF NOT EXISTS subscriptions (     -- a studio's paid plan, as Paddle last reported it (lib/paddle.js)
  studio_id INTEGER PRIMARY KEY REFERENCES studios(id) ON DELETE CASCADE,
  paddle_subscription_id TEXT NOT NULL UNIQUE,
  paddle_customer_id TEXT,
  plan TEXT,                                 -- indie, studio or publisher
  billing_period TEXT,                       -- monthly or yearly
  founding INTEGER NOT NULL DEFAULT 0,       -- 1 = one of the first 10 studios: 50% off for as long as it keeps a plan
  extra_games INTEGER NOT NULL DEFAULT 0,    -- extras bought on top of the plan (Indie and Studio)
  extra_logins INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,                      -- active, trialing, past_due, paused, canceled
  period_ends_at TEXT,
  scheduled_change TEXT,                     -- e.g. "cancel 2027-12-01T00:00:00Z"
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS checkouts (         -- which studio started which Paddle transaction
  transaction_id TEXT PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  plan TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS billing_events (    -- Paddle webhook events already handled (each once)
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  received_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS studio_people (    -- who can log in to a studio, and their role (lib/people.js)
  id INTEGER PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,                -- one studio per email address
  role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
  invited_by TEXT,
  created_at TEXT NOT NULL,
  joined_at TEXT                             -- first login (owners: when the studio was made); NULL = invite not used yet
);
CREATE TABLE IF NOT EXISTS login_tokens (
  token_hash TEXT PRIMARY KEY,               -- sha256 of the token in the emailed link
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  person_id INTEGER REFERENCES studio_people(id) ON DELETE CASCADE,   -- who logs in (NULL in older rows: the owner)
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE TABLE IF NOT EXISTS signup_tokens (    -- self-serve sign-ups waiting for their email to be confirmed (lib/signup.js)
  token_hash TEXT PRIMARY KEY,               -- sha256 of the token in the emailed link
  email TEXT NOT NULL,
  studio_name TEXT NOT NULL,
  plan TEXT,                                 -- the plan they were choosing, e.g. "indie:monthly", to go on to after
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  session_hash TEXT PRIMARY KEY,             -- sha256 of the cookie value
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  person_id INTEGER REFERENCES studio_people(id) ON DELETE CASCADE,   -- who is logged in (NULL in older rows: the owner)
  csrf TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,                  -- at most SESSION_DAYS after login
  seen_at TEXT                               -- last use (updated at most hourly); idle sessions end after IDLE_DAYS
);
CREATE TABLE IF NOT EXISTS studio_settings (
  studio_id INTEGER PRIMARY KEY REFERENCES studios(id) ON DELETE CASCADE,
  currency TEXT NOT NULL DEFAULT '€',
  -- The columns below were per studio before games existed; they're copied into the first game and no longer used
  steam_cut_pct REAL NOT NULL DEFAULT 30,
  usd_rate REAL NOT NULL DEFAULT 1,
  start_month TEXT NOT NULL DEFAULT '',
  apps TEXT NOT NULL DEFAULT '',
  advance_cents INTEGER NOT NULL DEFAULT 0,
  recoup_flat INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS games (
  id INTEGER PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  apps TEXT NOT NULL DEFAULT '',             -- Steam app IDs that belong to this game; empty = all of the studio's
  steam_cut_pct REAL NOT NULL DEFAULT 30,
  usd_rate REAL NOT NULL DEFAULT 1,          -- USD to the studio's currency, unless a month has its own
  start_month TEXT NOT NULL DEFAULT '',      -- YYYY-MM; sales before it are left out
  advance_cents INTEGER NOT NULL DEFAULT 0,  -- amount recouped first, in the studio's currency
  recoup_flat INTEGER NOT NULL DEFAULT 0,    -- 1 = one-time flat fees are recouped too
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS revenue_months (
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  month TEXT NOT NULL,                       -- YYYY-MM
  steam_cut_pct REAL,                        -- NULL = the game's default
  usd_rate REAL,                             -- NULL = the game's default
  other_cents INTEGER NOT NULL DEFAULT 0,    -- other stores typed by hand, in the studio's currency
  override_cents INTEGER,                    -- what actually reached the bank; NULL = calculated
  PRIMARY KEY (game_id, month)
);
CREATE TABLE IF NOT EXISTS team_members (
  id INTEGER PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  share_pct REAL NOT NULL DEFAULT 0,
  starts TEXT NOT NULL DEFAULT 'first' CHECK (starts IN ('first', 'after')),  -- of all revenue, or after recoupment
  cap_cents INTEGER,                         -- NULL = no cap
  flat_cents INTEGER,                        -- NULL = no flat pay
  flat_when TEXT NOT NULL DEFAULT 'once' CHECK (flat_when IN ('once', 'monthly')),
  joined TEXT,                               -- 'YYYY-MM' the person joined; NULL = from the start
  link_hash TEXT UNIQUE,                     -- sha256 of the private statements link token
  link_enc TEXT,                             -- the same token, encrypted, so the studio can copy the link
  created_at TEXT NOT NULL
);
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
CREATE TABLE IF NOT EXISTS imports (
  id INTEGER PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  store TEXT NOT NULL,                       -- e.g. "itch.io", "Steam (CSV)"
  file_name TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  rows_used INTEGER NOT NULL,
  total_cents INTEGER NOT NULL,              -- in the studio's currency, after the store's cut
  settings TEXT NOT NULL                     -- JSON: columns, rate and cut used
);
CREATE TABLE IF NOT EXISTS import_drafts (    -- an uploaded file while the studio picks its columns; deleted after a day
  id INTEGER PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  store TEXT NOT NULL,
  file_name TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS import_months (
  import_id INTEGER NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  cents INTEGER NOT NULL,
  PRIMARY KEY (import_id, month)
);
CREATE TABLE IF NOT EXISTS history (
  id INTEGER PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  game_id INTEGER,                           -- NULL = the whole studio; kept as a plain number if the game is deleted
  at TEXT NOT NULL,
  who TEXT NOT NULL,                         -- the studio's login email, or "Dioba" for automatic changes
  what TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS store_keys (        -- API keys for stores other than Steam (lib/stores.js); today only itch.io
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  store TEXT NOT NULL CHECK (store IN ('itch')),
  key_enc TEXT NOT NULL,                     -- AES-256-GCM, bound to 'studio:<id>:<store>' (lib/secret.js)
  key_hint TEXT NOT NULL,                    -- last 4 characters, to recognise it
  added_at TEXT NOT NULL,
  last_ok_at TEXT,                           -- last good sync
  last_error TEXT,                           -- last failed sync's message, in plain words; NULL after a good one
  running_since TEXT,                        -- a sync is running (the daily timer and "Sync now" must not overlap)
  PRIMARY KEY (studio_id, store)
);
CREATE TABLE IF NOT EXISTS store_imports (     -- a sales report file imported for a store without an API (Epic Games Store)
  id INTEGER PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  store TEXT NOT NULL,
  file_name TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  who TEXT NOT NULL DEFAULT '',
  rows_used INTEGER NOT NULL,
  first_date TEXT,
  last_date TEXT
);
CREATE TABLE IF NOT EXISTS store_drafts (      -- an uploaded Epic report while the studio checks the preview; deleted after a day
  id INTEGER PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  store TEXT NOT NULL,
  file_name TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS store_sales (       -- daily sales from itch.io (sync) and Epic (imported reports), next to Steam's sales table
  id INTEGER PRIMARY KEY,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  store TEXT NOT NULL CHECK (store IN ('itch', 'epic')),
  date TEXT NOT NULL,                        -- YYYY-MM-DD (itch.io: the UTC day the sync saw the change; Epic: the report's date)
  product_id TEXT NOT NULL,                  -- the store's game or offer id (or its name when a report has no id)
  product_name TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',          -- ISO 3166-1 alpha-2, '' = not known
  platform TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL,                    -- ISO 4217 code of the amounts below, e.g. USD
  gross_units INTEGER NOT NULL DEFAULT 0,
  returned_units INTEGER NOT NULL DEFAULT 0, -- positive
  net_units INTEGER NOT NULL DEFAULT 0,
  gross4 INTEGER NOT NULL DEFAULT 0,         -- amounts in currency x 10,000, before the store's cut
  returns4 INTEGER NOT NULL DEFAULT 0,       -- refunds, positive
  tax4 INTEGER NOT NULL DEFAULT 0,
  net4 INTEGER NOT NULL DEFAULT 0,           -- gross less refunds less tax, before the store's cut (like Steam's net)
  import_id INTEGER REFERENCES store_imports(id) ON DELETE CASCADE   -- NULL = from the itch.io sync
);
CREATE INDEX IF NOT EXISTS store_sales_by_date ON store_sales (studio_id, store, date);
CREATE TABLE IF NOT EXISTS itch_snapshots (    -- itch.io's lifetime totals per game, once a day: a day's sales = the difference
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  itch_game_id TEXT NOT NULL,
  taken_on TEXT NOT NULL,                    -- YYYY-MM-DD (UTC)
  title TEXT NOT NULL DEFAULT '',
  earnings TEXT NOT NULL,                    -- JSON {"USD": 5047, ...}: itch.io's earnings[].amount per currency, in cents
  purchases INTEGER NOT NULL DEFAULT 0,
  downloads INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (studio_id, itch_game_id, taken_on)
);
CREATE TABLE IF NOT EXISTS game_products (     -- which itch.io / Epic products belong to a game; none for a store = all of them
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  store TEXT NOT NULL,
  product_id TEXT NOT NULL,
  PRIMARY KEY (game_id, store, product_id)
);
CREATE TABLE IF NOT EXISTS admin_events (     -- what was done to accounts from dioba.app/admin
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  who TEXT NOT NULL,
  what TEXT NOT NULL
);
`;

// Indexes that use columns older databases only get from migrate()
const INDEXES = `
CREATE INDEX IF NOT EXISTS games_by_studio ON games (studio_id);
CREATE INDEX IF NOT EXISTS team_by_game ON team_members (game_id);
CREATE INDEX IF NOT EXISTS imports_by_game ON imports (game_id);
CREATE INDEX IF NOT EXISTS history_by_studio ON history (studio_id, id);
`;

const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
const columns = (db, table) => db.prepare('PRAGMA table_info(' + table + ')').all().map((c) => c.name);

/** Brings a database made by an earlier release up to date. Safe to run every time. */
function migrate(db) {
  // Release 15: when an invited person first logged in. An invite nobody has used yet no longer stops that address
  // from signing up for a studio of its own. Everyone already there counts as joined.
  if (!columns(db, 'studio_people').includes('joined_at')) {
    db.exec('ALTER TABLE studio_people ADD COLUMN joined_at TEXT');
    db.exec('UPDATE studio_people SET joined_at = created_at');
  }
  // Release 14: itch.io sync and Epic Games Store imports (the new tables are in SCHEMA). Each game gets the store's cut
  // for both: itch.io reports gross revenue and keeps 10% by default; Epic keeps nothing of a game's first $1M a year,
  // then 12% (studios above that set 12).
  for (const [col, type] of [['itch_cut_pct', 'REAL NOT NULL DEFAULT 10'], ['epic_cut_pct', 'REAL NOT NULL DEFAULT 0']]) {
    if (!columns(db, 'games').includes(col)) db.exec('ALTER TABLE games ADD COLUMN ' + col + ' ' + type);
  }
  // Release 13: more of Steam's sales fields (units sold, returned and activated, discounts, sale type). Rows saved
  // before have none of them, so every studio with a Steam key downloads its whole Steam history again once.
  const salesCols = columns(db, 'sales');
  const salesNew = [['gross_units', 'INTEGER NOT NULL DEFAULT 0'], ['returned_units', 'INTEGER NOT NULL DEFAULT 0'],
    ['activated_units', 'INTEGER NOT NULL DEFAULT 0'], ['discount_pct', 'INTEGER NOT NULL DEFAULT 0'],
    ['discount_id', "TEXT NOT NULL DEFAULT ''"], ['sale_type', "TEXT NOT NULL DEFAULT ''"]].filter(([c]) => !salesCols.includes(c));
  if (salesNew.length) {
    tx(db, () => {
      for (const [col, type] of salesNew) db.exec('ALTER TABLE sales ADD COLUMN ' + col + ' ' + type);
      db.exec('DELETE FROM sync_queue WHERE studio_id IN (SELECT studio_id FROM steam_keys)');
      db.exec(`INSERT INTO sync_state (studio_id) SELECT studio_id FROM steam_keys WHERE true
        ON CONFLICT(studio_id) DO UPDATE SET highwatermark = '0', pending_highwatermark = NULL`);
    });
  }
  // Release 12: extra games and logins on top of a plan
  if (!columns(db, 'subscriptions').includes('extra_games')) db.exec('ALTER TABLE subscriptions ADD COLUMN extra_games INTEGER NOT NULL DEFAULT 0');
  if (!columns(db, 'subscriptions').includes('extra_logins')) db.exec('ALTER TABLE subscriptions ADD COLUMN extra_logins INTEGER NOT NULL DEFAULT 0');
  // Release 11: founding is a 50% discount on any plan, not a plan of its own
  if (!columns(db, 'subscriptions').includes('founding')) db.exec('ALTER TABLE subscriptions ADD COLUMN founding INTEGER NOT NULL DEFAULT 0');
  // Release 10: people who join a game later
  if (!columns(db, 'team_members').includes('joined')) db.exec('ALTER TABLE team_members ADD COLUMN joined TEXT');
  // Release 9: four plan tiers, paid monthly or yearly
  if (!columns(db, 'subscriptions').includes('billing_period')) db.exec('ALTER TABLE subscriptions ADD COLUMN billing_period TEXT');
  // Release 8: paid plans. Every studio that exists now is a beta studio, free for good unless changed.
  if (!columns(db, 'studios').includes('free')) db.exec('ALTER TABLE studios ADD COLUMN free INTEGER NOT NULL DEFAULT 1');
  // Release 7: several people per studio, each with their own login and role. Every studio's own email is its owner.
  for (const t of ['login_tokens', 'sessions']) {
    if (!columns(db, t).includes('person_id')) db.exec('ALTER TABLE ' + t + ' ADD COLUMN person_id INTEGER REFERENCES studio_people(id) ON DELETE CASCADE');
  }
  db.exec(`INSERT INTO studio_people (studio_id, email, role, created_at, joined_at)
    SELECT id, email, 'owner', created_at, created_at FROM studios
    WHERE id NOT IN (SELECT studio_id FROM studio_people WHERE role = 'owner') AND email NOT IN (SELECT email FROM studio_people)`);
  // Release 6 adds public demo studios
  if (!columns(db, 'studios').includes('demo_until')) db.exec('ALTER TABLE studios ADD COLUMN demo_until TEXT');
  // Release 5 ends sessions that haven't been used for a week
  if (!columns(db, 'sessions').includes('seen_at')) db.exec('ALTER TABLE sessions ADD COLUMN seen_at TEXT');
  // Release 4 added test accounts
  if (!columns(db, 'studios').includes('is_test')) db.exec('ALTER TABLE studios ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0');
  // Release 2 added the deal to studio_settings
  for (const [col, type] of [['advance_cents', 'INTEGER NOT NULL DEFAULT 0'], ['recoup_flat', 'INTEGER NOT NULL DEFAULT 0']]) {
    if (!columns(db, 'studio_settings').includes(col)) db.exec('ALTER TABLE studio_settings ADD COLUMN ' + col + ' ' + type);
  }
  const teamOld = !columns(db, 'team_members').includes('game_id');
  const revenueOld = !columns(db, 'revenue_months').includes('game_id');
  if (!teamOld && !revenueOld) return;
  // Release 3 added games: each existing studio gets one game with its old settings, and its revenue and team move into it
  tx(db, () => {
    const studios = db.prepare('SELECT id FROM studios WHERE id NOT IN (SELECT studio_id FROM games)').all();
    for (const st of studios) {
      db.prepare('INSERT OR IGNORE INTO studio_settings (studio_id) VALUES (?)').run(st.id);
      const s = db.prepare('SELECT * FROM studio_settings WHERE studio_id = ?').get(st.id);
      db.prepare(`INSERT INTO games (studio_id, name, apps, steam_cut_pct, usd_rate, start_month, advance_cents, recoup_flat, created_at)
        VALUES (?, 'My game', ?, ?, ?, ?, ?, ?, ?)`).run(st.id, s.apps, s.steam_cut_pct, s.usd_rate, s.start_month, s.advance_cents, s.recoup_flat, now());
    }
    const firstGame = '(SELECT MIN(id) FROM games WHERE games.studio_id = t.studio_id)';
    if (teamOld) {
      db.exec('ALTER TABLE team_members ADD COLUMN game_id INTEGER REFERENCES games(id) ON DELETE CASCADE');
      db.exec('UPDATE team_members AS t SET game_id = ' + firstGame + ' WHERE game_id IS NULL');
    }
    if (revenueOld) {
      db.exec(`CREATE TABLE revenue_months_v3 (
        game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
        studio_id INTEGER NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
        month TEXT NOT NULL, steam_cut_pct REAL, usd_rate REAL, other_cents INTEGER NOT NULL DEFAULT 0, override_cents INTEGER,
        PRIMARY KEY (game_id, month))`);
      db.exec('INSERT INTO revenue_months_v3 SELECT ' + firstGame + ', t.studio_id, t.month, t.steam_cut_pct, t.usd_rate, t.other_cents, t.override_cents FROM revenue_months AS t');
      db.exec('DROP TABLE revenue_months');
      db.exec('ALTER TABLE revenue_months_v3 RENAME TO revenue_months');
    }
  });
}

function open(file) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  migrate(db);
  db.exec(INDEXES);
  return db;
}

/** Runs fn inside a transaction; rolls back if it throws. */
function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

module.exports = { open, tx, now };
