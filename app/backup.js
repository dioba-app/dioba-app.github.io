#!/usr/bin/env node
'use strict';
/*
 * Dioba backups: command line. On the server it runs as root through `dioba-backup`, every night from
 * dioba-backup.timer. Settings come from /etc/dioba-app/backup.env.
 *
 *   dioba-backup run                      make a backup, keep a local copy, upload it, download it again and test-restore it
 *   dioba-backup verify [latest|<file>]   test-restore a backup (latest in storage, or a local file)
 *   dioba-backup list                     backups in storage and on this server
 *   dioba-backup restore <latest|<file>|<name>> <folder>
 *                                         write a backup's files into an empty folder (the live files are never touched)
 *
 * Settings (environment):
 *   BACKUP_KEY_FILE (/etc/dioba-app/backup.key), BACKUP_DIR (/var/backups/dioba), BACKUP_KEEP_DAYS (30)
 *   S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY, S3_PREFIX (dioba/): off-server storage
 *   DIOBA_APP_DB, DIOBA_API_DB, DIOBA_APP_SECRET_FILE: what is backed up
 */
const fs = require('node:fs');
const path = require('node:path');
const backup = require('./lib/backup');
const s3 = require('./lib/s3');

const LOCAL_KEEP = 3;

function config(env = process.env) {
  return {
    keyFile: env.BACKUP_KEY_FILE || '/etc/dioba-app/backup.key',
    dir: env.BACKUP_DIR || '/var/backups/dioba',
    keepDays: Number(env.BACKUP_KEEP_DAYS || 30),
    sources: [
      { name: 'dioba-app.db', db: env.DIOBA_APP_DB || '/var/lib/dioba-app/dioba-app.db' },
      { name: 'dioba-api.db', db: env.DIOBA_API_DB || '/var/lib/dioba-api/dioba.db', optional: true },
      { name: 'secret.key', file: env.DIOBA_APP_SECRET_FILE || '/etc/dioba-app/secret.key' }
    ],
    storage: env.S3_ENDPOINT && env.S3_BUCKET && env.S3_ACCESS_KEY && env.S3_SECRET_KEY
      ? { endpoint: env.S3_ENDPOINT, region: env.S3_REGION || 'us-east-1', bucket: env.S3_BUCKET, accessKey: env.S3_ACCESS_KEY, secretKey: env.S3_SECRET_KEY,
          prefix: (env.S3_PREFIX === undefined ? 'dioba/' : env.S3_PREFIX) }
      : null
  };
}

function localBackups(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => backup.dateOf(n)).sort();
}

/** The nightly job. Returns a list of lines for the log; throws on any failure. */
async function run(cfg, { fetchImpl, now = new Date(), log = console.log } = {}) {
  const key = backup.loadKey(cfg.keyFile);
  const made = backup.create(cfg.sources, key, now);
  const name = backup.nameFor(now);
  fs.mkdirSync(cfg.dir, { recursive: true, mode: 0o700 });
  const localFile = path.join(cfg.dir, name);
  fs.writeFileSync(localFile, made.blob, { mode: 0o600 });
  log('Backup ' + name + ': ' + made.files.map((f) => f.name + ' ' + f.size + ' bytes').join(', ') + (made.skipped.length ? '; not found, skipped: ' + made.skipped.join(', ') : '') + '.');
  for (const old of localBackups(cfg.dir).slice(0, -LOCAL_KEEP)) fs.rmSync(path.join(cfg.dir, old), { force: true });

  if (!cfg.storage) {
    const v = backup.verify(made.blob, key);
    log('Test restore of the local copy: ' + v.summary.join('; ') + '.');
    throw new Error('Off-server storage is not set up (S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY in /etc/dioba-app/backup.env), so this backup is only on this server.');
  }
  const store = s3.client(cfg.storage, fetchImpl);
  const remote = cfg.storage.prefix + name;
  await store.put(remote, made.blob);
  // The test restore: download what was uploaded and check every database in it
  const back = await store.get(remote);
  if (!back.equals(made.blob)) throw new Error('The uploaded backup came back different from what was sent.');
  const v = backup.verify(back, key);
  log('Uploaded to ' + cfg.storage.bucket + '/' + remote + ' and test-restored: ' + v.summary.join('; ') + '.');
  const old = backup.toPrune((await store.list(cfg.storage.prefix)).map((k) => k.slice(cfg.storage.prefix.length)).filter((n) => !n.includes('/')), now, cfg.keepDays);
  for (const n of old) await store.del(cfg.storage.prefix + n);
  if (old.length) log('Deleted ' + old.length + ' backup(s) older than ' + cfg.keepDays + ' days from storage.');
  return { name, summary: v.summary };
}

/** Finds a backup: "latest" (storage, else local), a local file path, or a name in storage. */
async function fetchBackup(cfg, which, fetchImpl) {
  if (which && which !== 'latest' && fs.existsSync(which)) return { label: which, blob: fs.readFileSync(which) };
  if (cfg.storage) {
    const store = s3.client(cfg.storage, fetchImpl);
    let n = which;
    if (!n || n === 'latest') {
      const names = (await store.list(cfg.storage.prefix)).map((k) => k.slice(cfg.storage.prefix.length)).filter((x) => backup.dateOf(x)).sort();
      if (!names.length) throw new Error('There are no backups in storage yet.');
      n = names[names.length - 1];
    }
    return { label: cfg.storage.bucket + '/' + cfg.storage.prefix + n, blob: await store.get(cfg.storage.prefix + path.basename(n)) };
  }
  const local = localBackups(cfg.dir);
  if ((!which || which === 'latest') && local.length) return { label: path.join(cfg.dir, local[local.length - 1]), blob: fs.readFileSync(path.join(cfg.dir, local[local.length - 1])) };
  throw new Error('No backup found' + (which ? ': ' + which : '') + '.');
}

async function main(argv, cfg = config()) {
  const [cmd, a, b] = argv;
  if (cmd === 'run') { await run(cfg); return; }
  if (cmd === 'verify') {
    const f = await fetchBackup(cfg, a || 'latest');
    const v = backup.verify(f.blob, backup.loadKey(cfg.keyFile));
    console.log(f.label + ' (made ' + v.created + ' on ' + v.host + '): ' + v.summary.join('; '));
    return;
  }
  if (cmd === 'list') {
    if (cfg.storage) {
      const names = (await s3.client(cfg.storage).list(cfg.storage.prefix)).filter((k) => backup.dateOf(k)).sort();
      console.log('In storage (' + cfg.storage.bucket + '/' + cfg.storage.prefix + '): ' + names.length + '\n' + names.map((n) => '  ' + n.slice(cfg.storage.prefix.length)).join('\n'));
    } else console.log('Off-server storage is not set up.');
    const local = localBackups(cfg.dir);
    console.log('On this server (' + cfg.dir + '): ' + local.length + '\n' + local.map((n) => '  ' + n).join('\n'));
    return;
  }
  if (cmd === 'restore') {
    if (!b) throw new Error('Usage: dioba-backup restore <latest|file|name> <empty folder>');
    const f = await fetchBackup(cfg, a);
    const r = backup.restoreTo(f.blob, backup.loadKey(cfg.keyFile), b);
    console.log('Restored ' + f.label + ' (made ' + r.created + ') into ' + b + ':\n' + r.files.map((x) => '  ' + x).join('\n') +
      '\nTo use it: stop dioba-studio and dioba-api, copy each file over the live one (see app/README.md), then start them again.');
    return;
  }
  console.log('Usage: dioba-backup run | verify [latest|file] | list | restore <latest|file|name> <folder>');
  process.exitCode = 2;
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => { console.error('Backup failed: ' + e.message); process.exit(1); });
}

module.exports = { config, run, main, fetchBackup };
