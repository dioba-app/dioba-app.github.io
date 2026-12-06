// Tests for Dioba's encrypted backups (app/backup.js, app/lib/backup.js, app/lib/s3.js). Run: node tests/backup.test.js
'use strict';
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { open } = require('../app/lib/db');
const secretLib = require('../app/lib/secret');
const studios = require('../app/lib/studios');
const backup = require('../app/lib/backup');
const s3 = require('../app/lib/s3');
const cli = require('../app/backup');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dioba-backup-'));
const keyFile = path.join(tmp, 'backup.key');
fs.writeFileSync(keyFile, crypto.randomBytes(32).toString('hex') + '\n');
const key = backup.loadKey(keyFile);
secretLib.createSecretFile(path.join(tmp, 'secret.key'));
const appDbFile = path.join(tmp, 'app.db');
const appDb = open(appDbFile);                        // stays open (WAL), like the running app
studios.addStudio(appDb, 'Moth Games', 'lead@moth.example');
const apiDbFile = path.join(tmp, 'api.db');
const apiDb = new DatabaseSync(apiDbFile);
apiDb.exec("CREATE TABLE signups (id INTEGER PRIMARY KEY, email TEXT); INSERT INTO signups (email) VALUES ('a@example.com'), ('b@example.com');");
apiDb.close();

// A fake S3 server: checks every request's signature, stores objects in memory
const ACCESS = 'TESTACCESSKEY', SECRET = 'test/secret+key';
const objects = new Map();
let rejected = 0;
const storage = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    const u = new URL(req.url, 'http://x');
    const query = Object.fromEntries(u.searchParams);
    const want = s3.sign({ method: req.method, host: req.headers.host, path: u.pathname, query, payloadHash: s3.sha256(body),
      accessKey: ACCESS, secretKey: SECRET, region: 'eu-central', date: new Date(req.headers['x-amz-date'].replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z')) });
    if (req.headers.authorization !== want.Authorization) { rejected++; res.writeHead(403); return res.end('<Error><Code>SignatureDoesNotMatch</Code></Error>'); }
    const m = u.pathname.match(/^\/bucket(?:\/(.*))?$/);
    if (!m) { res.writeHead(404); return res.end(); }
    const k = m[1] ? decodeURIComponent(m[1]) : '';
    if (req.method === 'PUT') { objects.set(k, body); res.writeHead(200); return res.end(); }
    if (req.method === 'DELETE') { objects.delete(k); res.writeHead(204); return res.end(); }
    if (req.method === 'GET' && k) { if (!objects.has(k)) { res.writeHead(404); return res.end('<Error><Code>NoSuchKey</Code></Error>'); } res.writeHead(200); return res.end(objects.get(k)); }
    const keys = [...objects.keys()].filter((x) => x.startsWith(query.prefix || '')).sort();
    res.writeHead(200, { 'Content-Type': 'application/xml' });
    res.end('<ListBucketResult><IsTruncated>false</IsTruncated>' + keys.map((x) => '<Contents><Key>' + x + '</Key></Contents>').join('') + '</ListBucketResult>');
  });
});

function cfg(storageOn, secretKey = SECRET) {
  return cli.config({
    BACKUP_KEY_FILE: keyFile, BACKUP_DIR: path.join(tmp, 'local'), BACKUP_KEEP_DAYS: '30',
    DIOBA_APP_DB: appDbFile, DIOBA_API_DB: apiDbFile, DIOBA_APP_SECRET_FILE: path.join(tmp, 'secret.key'),
    ...(storageOn ? { S3_ENDPOINT: storageOn, S3_REGION: 'eu-central', S3_BUCKET: 'bucket', S3_ACCESS_KEY: ACCESS, S3_SECRET_KEY: secretKey, S3_PREFIX: 'dioba/' } : {})
  });
}

const tests = [];
const test = (n, fn) => tests.push([n, fn]);
let endpoint;
const quiet = () => {};

test('a backup holds both databases and the secret key, encrypted', () => {
  const made = backup.create(cfg(null).sources, key);
  assert.deepStrictEqual(made.files.map((f) => f.name), ['dioba-app.db', 'dioba-api.db', 'secret.key']);
  assert.ok(!made.blob.includes(Buffer.from('lead@moth.example')));
  assert.ok(!made.blob.includes(Buffer.from('SQLite format')));
  const m = backup.open(made.blob, key);
  assert.ok(m.files[2].data.equals(fs.readFileSync(path.join(tmp, 'secret.key'))));
  const v = backup.verify(made.blob, key);
  assert.match(v.summary.join(' '), /dioba-app\.db OK \(studios 1/);
  assert.match(v.summary.join(' '), /dioba-api\.db OK \(signups 2\)/);
});

test('a wrong key or a changed byte is refused', () => {
  const made = backup.create(cfg(null).sources, key);
  assert.throws(() => backup.open(made.blob, crypto.randomBytes(32)), /wrong backup key, or the file is damaged/);
  const bad = Buffer.from(made.blob); bad[bad.length - 5] ^= 1;
  assert.throws(() => backup.open(bad, key), /can't be decrypted/);
  assert.throws(() => backup.open(Buffer.from('hello'), key), /not a Dioba backup/);
});

test('the snapshot includes changes still in the write-ahead log of the running app', () => {
  studios.addStudio(appDb, 'Second Studio', 'two@example.com');
  const v = backup.verify(backup.create(cfg(null).sources, key).blob, key);
  assert.match(v.summary.join(' '), /studios 2/);
});

test('without off-server storage the job keeps a tested local copy and still fails loudly', async () => {
  await assert.rejects(cli.run(cfg(null), { log: quiet }), /Off-server storage is not set up/);
  assert.strictEqual(fs.readdirSync(path.join(tmp, 'local')).length, 1);
});

test('the nightly job uploads, downloads again, test-restores, and keeps 3 local copies', async () => {
  const lines = [];
  for (let i = 0; i < 4; i++) await cli.run(cfg(endpoint), { now: new Date(Date.UTC(2026, 11, 2, 3, 30, i)), log: (l) => lines.push(l) });
  assert.strictEqual(objects.size, 4);
  assert.match(lines.join('\n'), /Uploaded to bucket\/dioba\/dioba-2026-12-02T033003Z\.bak and test-restored: dioba-app\.db OK/);
  assert.strictEqual(fs.readdirSync(path.join(tmp, 'local')).length, 3);
  assert.strictEqual(rejected, 0);
});

test('old backups in storage are deleted after the keep period, never the newest 7', async () => {
  objects.clear();
  const day = (d) => new Date(Date.UTC(2026, 9, 1) + d * 86400e3);
  for (let d = 0; d < 12; d++) objects.set('dioba/' + backup.nameFor(day(d)), Buffer.from('x'));
  objects.set('dioba/notes.txt', Buffer.from('not a backup'));
  await cli.run(cfg(endpoint), { now: day(40), log: quiet });
  const left = [...objects.keys()].sort();
  // the new one + days 4..11 (within 30 days of day 40 or among the newest 7) + notes.txt; days 0..3 are older than 30 days
  assert.ok(!left.includes('dioba/' + backup.nameFor(day(3))));
  assert.ok(left.includes('dioba/' + backup.nameFor(day(10))));
  assert.ok(left.includes('dioba/notes.txt'));
  assert.deepStrictEqual(backup.toPrune([backup.nameFor(day(0)), backup.nameFor(day(1))], day(400), 30), []);   // fewer than 7: keep all
});

test('a wrong storage secret fails with the storage error, and nothing is uploaded', async () => {
  const before = objects.size;
  await assert.rejects(cli.run(cfg(endpoint, 'wrong'), { log: quiet }), /HTTP 403 \(SignatureDoesNotMatch\)/);
  assert.strictEqual(objects.size, before);
});

test('restore writes the files into an empty folder, never over existing ones', async () => {
  const c = cfg(endpoint);
  const f = await cli.fetchBackup(c, 'latest', globalThis.fetch);
  const dir = path.join(tmp, 'restored');
  const r = backup.restoreTo(f.blob, key, dir);
  assert.strictEqual(r.files.length, 3);
  const db = new DatabaseSync(path.join(dir, 'dioba-app.db'), { readOnly: true });
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM studios').get().n, 2);
  db.close();
  assert.ok(fs.readFileSync(path.join(dir, 'secret.key')).equals(fs.readFileSync(path.join(tmp, 'secret.key'))));
  assert.throws(() => backup.restoreTo(f.blob, key, dir), /already exists/);
});

test("after reading a database, SQLite's -wal/-shm files go back to the database's owner", () => {
  // The backup runs as root: files it leaves behind must not lock the owning service out of its own database.
  const real = { statSync: fs.statSync, chownSync: fs.chownSync, chmodSync: fs.chmodSync };
  const calls = [];
  fs.statSync = (f) => f.endsWith('.db') ? { uid: 997, gid: 997, mode: 0o100600 } : { uid: 0, gid: 0, mode: 0o100600 };
  fs.chownSync = (f, u, g) => calls.push([path.basename(f), u, g]);
  fs.chmodSync = () => {};
  try { backup.giveBack(path.join(tmp, 'api.db')); } finally { Object.assign(fs, real); }
  assert.deepStrictEqual(calls, [['api.db-wal', 997, 997], ['api.db-shm', 997, 997]]);
  backup.giveBack(path.join(tmp, 'missing.db'));          // nothing there: no error
  const conf = fs.readFileSync(path.join(__dirname, '..', 'app', 'systemd', 'hardening-backup.conf'), 'utf8');
  assert.match(conf, /CapabilityBoundingSet=.*CAP_CHOWN/);
  // ~@privileged blocks chown, so @chown must be allowed again after it (systemd applies the lines in order)
  assert.ok(conf.indexOf('SystemCallFilter=@chown') > conf.indexOf('SystemCallFilter=~@privileged'), '@chown allowed after ~@privileged');
});

test('if the hand-back fails, the backup run fails (so the alert emails you) instead of hiding it', () => {
  const real = { statSync: fs.statSync, chownSync: fs.chownSync, error: console.error }, code = process.exitCode, said = [];
  fs.statSync = (f) => f.endsWith('.db') ? { uid: 997, gid: 997, mode: 0o100600 } : { uid: 0, gid: 0, mode: 0o100600 };
  fs.chownSync = () => { const e = new Error('Operation not permitted'); e.code = 'EPERM'; throw e; };
  console.error = (m) => said.push(m);
  try {
    backup.giveBack(path.join(tmp, 'api.db'));
    assert.strictEqual(process.exitCode, 1);
    assert.match(said.join('\n'), /Could not give .*api\.db-wal back to its owner \(EPERM\)\. Fix: chown 997:997/);
  } finally { fs.statSync = real.statSync; fs.chownSync = real.chownSync; console.error = real.error; process.exitCode = code; }
});

storage.listen(0, '127.0.0.1', async () => {
  endpoint = 'http://127.0.0.1:' + storage.address().port;
  let passed = 0;
  for (const [n, fn] of tests) {
    try { await fn(); passed++; } catch (e) { console.error('FAIL: ' + n + '\n', e); process.exitCode = 1; }
  }
  console.log('backup tests: ' + passed + ' of ' + tests.length + ' passed');
  storage.close(); appDb.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* Windows file locks */ }
});
