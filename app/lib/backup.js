'use strict';
/*
 * Encrypted backups of Dioba's data.
 *
 * A backup holds a consistent snapshot of each SQLite database (VACUUM INTO, safe while the apps run) and the
 * secret key that decrypts studios' Steam keys. It is gzipped and encrypted with AES-256-GCM using a separate
 * backup key (/etc/dioba-app/backup.key). Without the backup key a backup can't be read, so keep a copy of that
 * key somewhere safe away from the server; with it, a backup restores everything.
 *
 * File format: "DIOBAK1\n" + 12-byte IV + 16-byte tag + ciphertext of gzip(JSON manifest with the files).
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');

const MAGIC = Buffer.from('DIOBAK1\n');
const AAD = Buffer.from('dioba-backup-v1');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

function loadKey(file) {
  const hex = fs.readFileSync(file, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('The backup key is not a 32-byte hex key: ' + file);
  return Buffer.from(hex, 'hex');
}

/**
 * The backup runs as root. Opening a database can leave SQLite's -wal and -shm files behind, created by root with
 * private permissions; the service that owns the database then can't open it ("unable to open database file").
 * This hands them back to the database file's owner.
 */
function giveBack(dbFile) {
  let st;
  try { st = fs.statSync(dbFile); } catch (e) { return; }
  for (const f of [dbFile + '-wal', dbFile + '-shm']) {
    let s;
    try { s = fs.statSync(f); } catch (e) { continue; }                     // not there: nothing to hand back
    try {
      if (s.uid !== st.uid || s.gid !== st.gid) fs.chownSync(f, st.uid, st.gid);
      if ((s.mode & 0o600) !== 0o600) fs.chmodSync(f, (s.mode & 0o777) | 0o600);
    } catch (e) {
      // The backup itself is fine, but the owning service can't open its database until this is fixed: fail the
      // run (so the failure alert emails you) instead of hiding it
      console.error('Could not give ' + f + ' back to its owner (' + e.code + '). Fix: chown ' + st.uid + ':' + st.gid + ' ' + f);
      process.exitCode = 1;
    }
  }
}

/** A consistent copy of a live SQLite database, as bytes. */
function snapshot(dbFile) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-snap-'));
  const out = path.join(dir, 'copy.db');
  try {
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try { db.exec("VACUUM INTO '" + out.replace(/'/g, "''") + "'"); } finally { db.close(); giveBack(dbFile); }
    return fs.readFileSync(out);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/**
 * Builds an encrypted backup.
 * sources: [{ name, db: path } | { name, file: path }]; missing optional sources are skipped and listed.
 */
function create(sources, key, now = new Date()) {
  const files = [], skipped = [];
  for (const s of sources) {
    const p = s.db || s.file;
    if (!fs.existsSync(p)) { if (s.optional) { skipped.push(s.name); continue; } throw new Error('Not found: ' + p); }
    const data = s.db ? snapshot(p) : fs.readFileSync(p);
    files.push({ name: s.name, kind: s.db ? 'sqlite' : 'file', size: data.length, sha256: sha(data), data: data.toString('base64') });
  }
  const manifest = { format: 1, created: now.toISOString(), host: os.hostname(), files };
  const plain = zlib.gzipSync(Buffer.from(JSON.stringify(manifest)), { level: 9 });
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(AAD);
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return { blob: Buffer.concat([MAGIC, iv, c.getAuthTag(), ct]), files: files.map((f) => ({ name: f.name, size: f.size })), skipped };
}

/** Decrypts and checks a backup. Returns the manifest with each file's data as a Buffer. */
function open(blob, key) {
  if (blob.length < MAGIC.length + 28 || !blob.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('This is not a Dioba backup.');
  const iv = blob.subarray(8, 20), tag = blob.subarray(20, 36);
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAAD(AAD); d.setAuthTag(tag);
  let plain;
  try { plain = Buffer.concat([d.update(blob.subarray(36)), d.final()]); }
  catch (e) { throw new Error('The backup can\'t be decrypted: wrong backup key, or the file is damaged.'); }
  const m = JSON.parse(zlib.gunzipSync(plain).toString('utf8'));
  for (const f of m.files) {
    f.data = Buffer.from(f.data, 'base64');
    if (sha(f.data) !== f.sha256) throw new Error('A file in the backup is damaged: ' + f.name);
  }
  return m;
}

/**
 * The test restore: decrypts a backup, writes each database to a temporary folder, and asks SQLite to check it.
 * Returns a short summary, or throws.
 */
function verify(blob, key) {
  const m = open(blob, key);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-verify-'));
  const out = [];
  try {
    for (const f of m.files) {
      if (f.kind !== 'sqlite') { out.push(f.name + ' (' + f.size + ' bytes)'); continue; }
      const p = path.join(dir, f.name);
      fs.writeFileSync(p, f.data);
      const db = new DatabaseSync(p, { readOnly: true });
      try {
        const ok = db.prepare('PRAGMA integrity_check').get();
        if (Object.values(ok)[0] !== 'ok') throw new Error(f.name + ' failed SQLite\'s integrity check.');
        const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((t) => t.name);
        const counts = tables.filter((t) => ['studios', 'team_members', 'statements', 'sales', 'reservations', 'signups', 'licences', 'licenses'].includes(t))
          .map((t) => t + ' ' + db.prepare('SELECT COUNT(*) AS n FROM "' + t + '"').get().n);
        out.push(f.name + ' OK' + (counts.length ? ' (' + counts.join(', ') + ')' : ''));
      } finally { db.close(); }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  return { created: m.created, host: m.host, summary: out };
}

/** Writes a backup's files into a folder (never over the live files). */
function restoreTo(blob, key, dir) {
  const m = open(blob, key);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of m.files) {
    const p = path.join(dir, path.basename(f.name));
    if (fs.existsSync(p)) throw new Error(p + ' already exists. Restore into an empty folder.');
    fs.writeFileSync(p, f.data, { mode: 0o600 });
  }
  return { created: m.created, files: m.files.map((f) => path.join(dir, path.basename(f.name))) };
}

/** Backup file names sort by time: dioba-2026-12-02T033000Z.bak */
const nameFor = (d) => 'dioba-' + d.toISOString().replace(/[:]/g, '').replace(/\.\d{3}Z$/, 'Z') + '.bak';
const dateOf = (name) => {
  const m = String(name).match(/dioba-(\d{4}-\d{2}-\d{2})T(\d{2})(\d{2})(\d{2})Z\.bak$/);
  return m ? new Date(m[1] + 'T' + m[2] + ':' + m[3] + ':' + m[4] + 'Z') : null;
};

/** Which backups to delete: older than keepDays, but never the newest keepAtLeast. */
function toPrune(names, now, keepDays, keepAtLeast = 7) {
  const dated = names.map((n) => ({ n, d: dateOf(n) })).filter((x) => x.d).sort((a, b) => b.d - a.d);
  return dated.slice(keepAtLeast).filter((x) => now - x.d > keepDays * 86400e3).map((x) => x.n);
}

module.exports = { loadKey, snapshot, giveBack, create, open, verify, restoreTo, nameFor, dateOf, toPrune };
