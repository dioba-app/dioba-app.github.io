#!/usr/bin/env node
'use strict';
/*
 * Alerts by email (to ALERT_TO, default hello@dioba.app), sent through Resend with the web app's settings.
 *
 *   node alert.js failed <unit>   a Dioba service failed: run by dioba-alert@.service (OnFailure= in each service)
 *   node alert.js check           the daily check (dioba-check.timer): certificate expiry and disk space
 *   node alert.js test            sends a test alert
 *
 * Environment: RESEND_API_KEY, MAIL_FROM (from /etc/dioba-app/app.env), ALERT_TO, ALERT_HOST (dioba.app),
 * ALERT_CERT_DAYS (14), ALERT_DISK_PERCENT (85).
 */
const tls = require('node:tls');
const fs = require('node:fs');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { sendMail } = require('./lib/mail');

const env = process.env;
const TO = env.ALERT_TO || 'hello@dioba.app';
const HOST = env.ALERT_HOST || 'dioba.app';
const CERT_DAYS = Number(env.ALERT_CERT_DAYS || 14);
const DISK_PERCENT = Number(env.ALERT_DISK_PERCENT || 85);
const mailCfg = { resendKey: env.RESEND_API_KEY || '', mailFrom: env.MAIL_FROM || 'Dioba <login@dioba.app>', devMail: env.DIOBA_DEV_MAIL === '1' };

/** Days until the certificate the site serves expires (checked over the network, like a visitor would). */
function certDaysLeft(host = HOST, port = 443) {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ host, port, servername: host, timeout: 15000 }, () => {
      const c = s.getPeerCertificate(); s.end();
      resolve(Math.floor((Date.parse(c.valid_to) - Date.now()) / 86400000));
    });
    s.on('error', reject); s.on('timeout', () => { s.destroy(); reject(new Error('timed out')); });
  });
}

/** Percent of the disk in use, like df. */
function diskPercent(path = '/') {
  const s = fs.statfsSync(path);
  return Math.round((1 - s.bavail / s.blocks) * 100);
}

/** The problems to report, from the measured numbers (pure, so it can be tested). */
function problems({ certDays, certError, disk }) {
  const out = [];
  if (certError) out.push('The certificate of ' + HOST + " couldn't be checked: " + certError + '.');
  else if (certDays < CERT_DAYS) out.push('The certificate of ' + HOST + ' expires in ' + certDays + ' day(s). Check renewal: certbot renew --dry-run');
  if (disk > DISK_PERCENT) out.push('The disk is ' + disk + '% full (alert above ' + DISK_PERCENT + '%). See what grew: du -xh / --max-depth=2 | sort -h | tail');
  return out;
}

function journal(unit) {
  return new Promise((resolve) => {
    execFile('journalctl', ['-u', unit, '-n', '25', '--no-pager', '-o', 'short-iso'], { timeout: 10000 }, (err, out) => resolve(err ? '(the log could not be read)' : out));
  });
}

async function alert(subject, text) {
  await sendMail(mailCfg, { to: TO, subject: '[Dioba alert] ' + subject, text: text + '\n\nServer: ' + os.hostname() + '\nTime: ' + new Date().toISOString() + '\n' });
}

async function main([cmd, arg]) {
  if (cmd === 'failed') {
    const unit = String(arg || '').replace(/[^\w@.-]/g, '');
    await alert(unit + ' failed', unit + ' stopped with an error. Its last log lines:\n\n' + await journal(unit) +
      '\nOn the server: systemctl status ' + unit + '   and   journalctl -u ' + unit + ' -n 100');
    console.log('Alert sent: ' + unit + ' failed');
  } else if (cmd === 'check') {
    const m = { disk: diskPercent('/') };
    try { m.certDays = await certDaysLeft(); } catch (e) { m.certError = e.message; }
    const p = problems(m);
    console.log('Check: certificate ' + (m.certError ? 'error' : m.certDays + ' days left') + ', disk ' + m.disk + '% used' + (p.length ? ', alerting' : ', all fine'));
    if (p.length) await alert(p.length === 1 ? p[0].split('.')[0] : p.length + ' things need attention', p.join('\n\n'));
  } else if (cmd === 'test') {
    await alert('test', 'This is a test alert. If you can read it, alerts reach you.');
    console.log('Test alert sent to ' + TO);
  } else {
    console.log('Usage: node alert.js failed <unit> | check | test');
    process.exitCode = 1;
  }
}

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error('Alert failed: ' + e.message); process.exit(1); });
module.exports = { problems, diskPercent, certDaysLeft };
