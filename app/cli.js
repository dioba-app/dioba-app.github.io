#!/usr/bin/env node
'use strict';
/*
 * Dioba Sync prototype: command line.
 *
 *   node cli.js init                         create the secret key file (once, as root)
 *   node cli.js add-studio "Name" email      add a studio, prints its number
 *   node cli.js set-key <studio>             paste the Steam Financial Web API key (hidden; checked with Steam)
 *   node cli.js studios                      list studios and their Steam and itch.io sync status
 *   node cli.js sync [<studio>|--all]        download new and changed Steam sales, then itch.io's totals
 *                                            (each store the studio has a key for; the itch.io key is added on the website)
 *   node cli.js report <studio>              net Steam sales per month and game
 *   node cli.js delete-studio <studio>       delete a studio and all its data
 *   node cli.js set-free email on|off        whether a studio needs a paid plan (beta studios: on = free)
 *
 * Environment: DIOBA_APP_DB (default /var/lib/dioba-app/dioba-app.db),
 *              DIOBA_APP_SECRET_FILE (default /etc/dioba-app/secret.key)
 */
const readline = require('node:readline');
const { open } = require('./lib/db');
const secretLib = require('./lib/secret');
const studios = require('./lib/studios');
const { syncStudio, monthlyReport } = require('./lib/sync');
const steam = require('./lib/steam');
const itch = require('./lib/itch');
const stores = require('./lib/stores');

const DB_FILE = process.env.DIOBA_APP_DB || '/var/lib/dioba-app/dioba-app.db';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error('Dioba Sync needs Node.js 22.13 or newer (this is ' + process.version + ').');
  process.exit(1);
}

function hiddenPrompt(question) {
  return new Promise((resolve) => {
    if (!process.stdin.isTTY) {   // piped in: read one line
      let data = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (c) => { data += c; });
      process.stdin.on('end', () => resolve(data.split(/\r?\n/)[0]));
      return;
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(question)) process.stdout.write(s); };
    rl.question(question, (a) => { rl.close(); process.stdout.write('\n'); resolve(a); });
  });
}

/**
 * What `sync` runs: [{ store: 'steam'|'itch', id }]. --all (or nothing): every Steam key, then every itch.io key.
 * One studio: each store it has a key for (Steam when it has neither, so the usual "no key yet" error shows).
 */
function syncTargets(db, arg) {
  const ids = (sql) => db.prepare(sql).all().map((r) => r.id);
  if (!arg || arg === '--all') {
    return ids('SELECT studio_id AS id FROM steam_keys ORDER BY studio_id').map((id) => ({ store: 'steam', id }))
      .concat(ids("SELECT studio_id AS id FROM store_keys WHERE store = 'itch' ORDER BY studio_id").map((id) => ({ store: 'itch', id })));
  }
  const id = Number(arg);
  const hasSteam = !!db.prepare('SELECT 1 FROM steam_keys WHERE studio_id = ?').get(id);
  const hasItch = !!stores.keyInfo(db, id, 'itch');
  const out = [];
  if (hasSteam || !hasItch) out.push({ store: 'steam', id });
  if (hasItch) out.push({ store: 'itch', id });
  return out;
}

const usd = (n) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function main(argv) {
  const [cmd, ...args] = argv;
  if (cmd === 'init') {
    const made = secretLib.createSecretFile();
    console.log(made ? 'Created the secret key file ' + secretLib.DEFAULT_FILE + '. Back it up somewhere safe: without it, saved Steam keys cannot be read.'
      : 'The secret key file already exists: ' + secretLib.DEFAULT_FILE);
    open(DB_FILE).close();
    console.log('Database ready: ' + DB_FILE);
    return;
  }
  const db = open(DB_FILE);
  try {
    if (cmd === 'add-studio') {
      const id = studios.addStudio(db, args[0], args[1]);
      console.log('Studio ' + id + ' added. Next: node cli.js set-key ' + id);
    } else if (cmd === 'set-key') {
      const id = Number(args[0]);
      const key = (await hiddenPrompt('Steam Financial Web API key (hidden): ')).trim();
      if (!args.includes('--no-check')) {
        await steam.changedDates((u) => steam.fetchJson(u), key, '0');   // fails if Steam refuses the key
      }
      studios.setKey(db, secretLib.loadSecret(), id, key);
      console.log('Key saved (encrypted). Next: node cli.js sync ' + id);
    } else if (cmd === 'studios') {
      const rows = studios.listStudios(db);
      if (!rows.length) console.log('No studios yet. Add one: node cli.js add-studio "Name" email@example.com');
      rows.forEach((r) => {
        const k = stores.keyInfo(db, r.id, 'itch');
        const itchPart = k ? ['itch.io key …' + k.key_hint, k.running_since ? 'itch.io syncing since ' + k.running_since : '',
          k.last_ok_at ? 'itch.io last sync ' + k.last_ok_at : 'itch.io never synced', k.last_error ? 'itch.io ERROR: ' + k.last_error : ''] : [];
        console.log(['#' + r.id, r.name, r.email, r.key_hint ? 'key …' + r.key_hint : 'no key',
          r.sales_rows + ' sales rows', r.last_ok_at ? 'last sync ' + r.last_ok_at : 'never synced', r.last_error ? 'ERROR: ' + r.last_error : '',
          ...itchPart].filter(Boolean).join('  |  '));
      });
    } else if (cmd === 'sync') {
      const secret = secretLib.loadSecret();
      let failed = 0;
      for (const { store, id } of syncTargets(db, args[0])) {
        const log = (m) => console.log('Studio ' + id + ': ' + m);
        try {
          if (store === 'itch') await itch.syncItch(db, secret, id, { log });
          else await syncStudio(db, secret, id, { log });
        } catch (e) { failed++; console.error('Studio ' + id + ': ' + stores.label(store) + ' sync failed: ' + e.message); }
      }
      if (failed) process.exitCode = 1;
    } else if (cmd === 'report') {
      const rows = monthlyReport(db, Number(args[0]));
      if (!rows.length) console.log('No sales stored yet.');
      rows.forEach((r) => console.log(r.month + '  ' + (r.game || 'app ' + r.appid).padEnd(32) + String(r.units).padStart(8) + ' units  ' + usd(r.net_usd).padStart(14) + ' net'));
    } else if (cmd === 'delete-studio') {
      const n = studios.deleteStudio(db, Number(args[0]));
      console.log(n ? 'Studio ' + args[0] + ' and all its data are deleted.' : 'No studio ' + args[0] + '.');
    } else if (cmd === 'set-free') {
      const on = args[1] !== 'off';
      const n = db.prepare('UPDATE studios SET free = ? WHERE email = ?').run(on ? 1 : 0, String(args[0] || '').trim().toLowerCase()).changes;
      if (!n) { console.error('No studio has the email ' + (args[0] || '(none given)') + '.'); process.exitCode = 1; }
      else console.log(args[0] + (on ? ' is free: it never needs a plan.' : ' needs a plan once BILLING_REQUIRED=1.'));
    } else {
      console.log('Commands: init, add-studio, set-key, studios, sync, report, delete-studio, set-free. See the top of cli.js.');
      process.exitCode = cmd ? 1 : 0;
    }
  } finally {
    db.close();
  }
}

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });

module.exports = { syncTargets };   // for tests
