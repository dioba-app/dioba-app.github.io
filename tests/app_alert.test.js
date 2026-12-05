// Tests for the email alerts (app/alert.js) and the systemd files that wire them up. Run: node tests/app_alert.test.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const alert = require('../app/alert');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const tests = [];
const test = (n, fn) => tests.push([n, fn]);

test('the daily check alerts on a certificate close to expiry or a full disk, and is quiet otherwise', () => {
  assert.deepStrictEqual(alert.problems({ certDays: 60, disk: 40 }), []);
  assert.match(alert.problems({ certDays: 13, disk: 40 })[0], /expires in 13 day/);
  assert.match(alert.problems({ certDays: 60, disk: 86 })[0], /86% full/);
  assert.strictEqual(alert.problems({ certDays: 3, disk: 95 }).length, 2);
  assert.match(alert.problems({ certError: 'timed out', disk: 10 })[0], /couldn't be checked: timed out/);
  const d = alert.diskPercent(root);
  assert.ok(d >= 0 && d <= 100);
});

test('a test alert goes out (printed instead of emailed without a Resend key)', () => {
  const out = execFileSync(process.execPath, [path.join(root, 'app', 'alert.js'), 'test'], { env: { PATH: process.env.PATH, DIOBA_DEV_MAIL: '1', ALERT_TO: 'you@example.com' }, encoding: 'utf8' });
  assert.match(out, /\[dev mail\] to you@example.com: \[Dioba alert\] test/);
  assert.match(out, /Test alert sent/);
});

test('every Dioba service alerts when it fails, and the alert units are installed', () => {
  for (const f of ['app/systemd/hardening.conf', 'app/systemd/hardening-backup.conf', 'server/dioba-api-hardening.conf']) {
    const s = read(f);
    assert.match(s, /^OnFailure=dioba-alert@%n\.service$/m, f);
    assert.match(s, /^CapabilityBoundingSet=/m, f);
    assert.match(s, /^SystemCallFilter=@system-service$/m, f);
    assert.match(s, /^SystemCallErrorNumber=EPERM$/m, f);
    assert.match(s, /^RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX$/m, f);
  }
  assert.match(read('app/systemd/hardening.conf'), /^CapabilityBoundingSet=$/m);                 // no root powers at all
  assert.doesNotMatch(read('app/systemd/hardening.conf'), /^MemoryDenyWriteExecute=true/m);       // Node's JIT needs it off
  assert.match(read('server/dioba-api-hardening.conf'), /^MemoryDenyWriteExecute=true$/m);         // fine for Python
  const inst = read('app/install-app.sh');
  for (const f of ['alert.js', 'systemd/dioba-alert@.service', 'systemd/dioba-check.service', 'systemd/dioba-check.timer', 'systemd/hardening.conf', 'systemd/hardening-backup.conf']) {
    assert.ok(inst.includes('"$HERE/' + f + '"'), 'install-app.sh installs ' + f);
  }
  assert.match(inst, /enable --now dioba-check\.timer/);
  assert.ok(read('server/install.sh').includes('"$HERE/dioba-api-hardening.conf"'));
  assert.match(read('app/systemd/dioba-alert@.service'), /alert\.js failed %i/);
});

let failed = 0;
for (const [n, fn] of tests) {
  try { fn(); console.log('ok   ' + n); } catch (e) { failed++; console.log('FAIL ' + n + '\n     ' + (e.stack || e).toString().split('\n').slice(0, 4).join('\n     ')); }
}
console.log('app alert tests: ' + (tests.length - failed) + ' of ' + tests.length + ' passed');
process.exit(failed ? 1 : 0);
