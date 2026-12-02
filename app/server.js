#!/usr/bin/env node
'use strict';
/*
 * Dioba Sync web app (beta): https://dioba.app/studio/
 * Runs on 127.0.0.1 behind nginx. Node.js only, no npm packages.
 *
 * Settings come from the environment (on the server: /etc/dioba-app/app.env, loaded by systemd):
 *   PORT (8790), BASE_URL (https://dioba.app), SERVER_IP (shown to studios for Steam's IP allowlist),
 *   RESEND_API_KEY, MAIL_FROM ("Dioba <login@dioba.app>"), DIOBA_APP_DB, DIOBA_APP_SECRET_FILE,
 *   DIOBA_DEV_MAIL=1 (local testing only: print login links instead of emailing them)
 */
const http = require('node:http');
const { open } = require('./lib/db');
const secretLib = require('./lib/secret');
const auth = require('./lib/auth');
const studios = require('./lib/studios');
const revenue = require('./lib/revenue');
const steam = require('./lib/steam');
const { syncStudio } = require('./lib/sync');
const { sendMail } = require('./lib/mail');
const pages = require('./lib/pages');
const pp = require('./lib/pages-payouts');
const team = require('./lib/team');
const payouts = require('./lib/payouts');

const COOKIE = 'dioba_session';
const MAX_BODY = 32 * 1024;

function rateLimiter(limit, windowMs) {
  const hits = new Map();
  return (k) => {
    const t = Date.now();
    const q = (hits.get(k) || []).filter((x) => t - x < windowMs);
    q.push(t); hits.set(k, q);
    if (hits.size > 5000) for (const [kk, v] of hits) if (!v.length || t - v[v.length - 1] > windowMs) hits.delete(kk);
    return q.length <= limit;
  };
}

/** Builds the request handler. Tests pass fakes for fetchJson (Steam) and mail. */
function createApp({ db, secret, config, fetchJson, mail, log = console }) {
  const steamFetch = fetchJson || ((u) => steam.fetchJson(u));
  const send = mail || ((msg) => sendMail(config, msg));
  const loginByIp = rateLimiter(10, 3600e3), loginByEmail = rateLimiter(5, 3600e3);
  const syncing = new Set();
  const secure = String(config.baseUrl || '').startsWith('https://');

  function cookies(req) {
    return Object.fromEntries(String(req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
  }
  function ip(req) {
    const a = req.socket.remoteAddress || '';
    return (a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1') && req.headers['x-real-ip'] ? String(req.headers['x-real-ip']) : a;
  }
  function body(req) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
      req.on('end', () => resolve(Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8')))));
      req.on('error', reject);
    });
  }
  function html(res, status, page, headers = {}) {
    res.writeHead(status, Object.assign({
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
    }, headers));
    res.end(page);
  }
  const redirect = (res, to, headers = {}) => { res.writeHead(303, Object.assign({ Location: to, 'Cache-Control': 'no-store' }, headers)); res.end(); };
  const setCookie = (v, maxAge) => COOKIE + '=' + v + '; Path=/studio; HttpOnly; SameSite=Lax; Max-Age=' + maxAge + (secure ? '; Secure' : '');
  const sameOrigin = (req) => {
    const o = req.headers.origin;
    if (!o || o === 'null') return !o;
    try { return new URL(o).host === (req.headers['x-forwarded-host'] || req.headers.host); } catch (e) { return false; }
  };
  const flash = (res, text, error, to = '/studio/') => redirect(res, to + '?' + (error ? 'err=' : 'ok=') + encodeURIComponent(text));
  const noticeOf = (url) => url.searchParams.get('err') ? { text: url.searchParams.get('err'), error: true } : url.searchParams.get('ok') ? { text: url.searchParams.get('ok') } : null;
  const studioOf = (sess) => db.prepare('SELECT id, name, email FROM studios WHERE id = ?').get(sess.studioId);

  function startSync(studioId) {
    if (syncing.has(studioId)) return false;
    syncing.add(studioId);
    syncStudio(db, secret, studioId, { fetchJson: steamFetch })
      .catch((e) => log.error('Studio ' + studioId + ': sync failed: ' + e.message))
      .finally(() => syncing.delete(studioId));
    return true;
  }

  function dashboard(req, res, sess, url) {
    const studio = db.prepare('SELECT id, name, email FROM studios WHERE id = ?').get(sess.studioId);
    const n = url.searchParams.get('err') ? { text: url.searchParams.get('err'), error: true } : url.searchParams.get('ok') ? { text: url.searchParams.get('ok') } : null;
    html(res, 200, pages.dashboardPage({
      studio, csrf: sess.csrf, notice: n, serverIp: config.serverIp || 'this server\'s address',
      key: db.prepare('SELECT key_hint FROM steam_keys WHERE studio_id = ?').get(studio.id),
      state: db.prepare('SELECT * FROM sync_state WHERE studio_id = ?').get(studio.id),
      lastRun: db.prepare('SELECT * FROM sync_runs WHERE studio_id = ? ORDER BY id DESC LIMIT 1').get(studio.id),
      syncing: syncing.has(studio.id) || !!db.prepare("SELECT 1 FROM sync_runs WHERE studio_id = ? AND status = 'running' AND started_at > ?").get(studio.id, new Date(Date.now() - 7200e3).toISOString()),
      settings: revenue.settings(db, studio.id), revenue: revenue.rows(db, studio.id)
    }));
  }

  return async function handle(req, res) {
    const url = new URL(req.url, 'http://local');
    const p = url.pathname.replace(/\/+$/, '') || '/';
    try {
      if (p === '/studio/health') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
      const sess = auth.session(db, cookies(req)[COOKIE]);

      if (req.method === 'GET' || req.method === 'HEAD') {
        if (p === '/studio') return sess ? dashboard(req, res, sess, url) : redirect(res, '/studio/login');
        if (p === '/studio/login') return sess ? redirect(res, '/studio/') : html(res, 200, pages.loginPage());
        if (p === '/studio/auth') return html(res, 200, pages.confirmLoginPage(url.searchParams.get('token') || ''));
        const link = p.match(/^\/studio\/s\/([A-Za-z0-9_-]{1,100})$/);
        if (link) {      // a collaborator\'s private statements link: no login, the link itself is the key
          const member = team.byLink(db, link[1]);
          if (!member) return html(res, 404, pages.messagePage('Link not found', 'This statements link doesn\'t work any more. Ask the studio for a new one.'), { 'Referrer-Policy': 'no-referrer' });
          return html(res, 200, pp.collaboratorPage(payouts.collaboratorView(db, member)), { 'Referrer-Policy': 'no-referrer' });
        }
        if (!sess && /^\/studio\/(team|payouts)(\/|$)/.test(p)) return redirect(res, '/studio/login');
        if (p === '/studio/team') {
          const studio = studioOf(sess), members = team.list(db, sess.studioId), links = {};
          for (const m of members) if (m.link_enc) links[m.id] = config.baseUrl + '/studio/s/' + team.linkToken(db, secret, m);
          return html(res, 200, pp.teamPage({ studio, csrf: sess.csrf, notice: noticeOf(url), members, settings: revenue.settings(db, sess.studioId), links }));
        }
        if (p === '/studio/payouts') {
          return html(res, 200, pp.payoutsPage({ studio: studioOf(sess), csrf: sess.csrf, notice: noticeOf(url), calc: payouts.calc(db, sess.studioId), sent: payouts.sentFor(db, sess.studioId) }));
        }
        const pm = p.match(/^\/studio\/payouts\/(\d{4}-\d{2})$/);
        if (pm) {
          const view = payouts.monthView(db, sess.studioId, pm[1]);
          if (view) return html(res, 200, pp.monthPage({ studio: studioOf(sess), csrf: sess.csrf, notice: noticeOf(url), view, today: new Date().toISOString().slice(0, 10) }));
        }
        return html(res, 404, pages.messagePage('Not found', 'That page isn\'t here.', ['Go to Dioba Sync', '/studio/']));
      }
      if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
      if (!sameOrigin(req)) return html(res, 403, pages.messagePage('Not allowed', 'That form came from another site.'));
      let f;
      try { f = await body(req); } catch (e) { return html(res, 413, pages.messagePage('Too large', 'That was more than a form should send.')); }

      if (p === '/studio/login') {
        const email = String(f.email || '').trim().toLowerCase().slice(0, 254);
        if (!loginByIp(ip(req)) || !loginByEmail(email)) return html(res, 429, pages.loginPage({ text: 'Too many login requests. Try again in an hour.', error: true }));
        const t = auth.requestLogin(db, email);
        if (t) {   // unknown emails get the same page, so nobody can test which studios have accounts
          const link = config.baseUrl + '/studio/auth?token=' + t.token;
          try {
            await send({ to: email, subject: 'Your Dioba login link',
              text: 'Log in to Dioba Sync:\n' + link + '\n\nThe link works once, for 15 minutes. If you didn\'t ask for it, ignore this email.',
              html: '<p>Log in to Dioba Sync:</p><p><a href="' + pages.esc(link) + '">Log in</a></p><p>The link works once, for 15 minutes. If you didn\'t ask for it, ignore this email.</p>' });
          } catch (e) { log.error('Login email failed: ' + e.message); }
        }
        return redirect(res, '/studio/login/sent');
      }
      if (p === '/studio/auth') {
        const s = auth.consumeLogin(db, String(f.token || ''));
        if (!s) return html(res, 400, pages.messagePage('That link has expired', 'Login links work once, for 15 minutes. Ask for a new one.', ['Get a new link', '/studio/login']));
        return redirect(res, '/studio/', { 'Set-Cookie': setCookie(s.cookie, auth.SESSION_DAYS * 86400) });
      }

      // Everything below needs a session and the form's CSRF token
      if (!sess) return redirect(res, '/studio/login');
      if (String(f.csrf || '') !== sess.csrf) return html(res, 403, pages.messagePage('Form expired', 'Reload the page and try again.', ['Back', '/studio/']));

      if (p === '/studio/logout') {
        auth.logout(db, cookies(req)[COOKIE]);
        return redirect(res, '/studio/login', { 'Set-Cookie': setCookie('', 0) });
      }
      if (p === '/studio/steam/key') {
        const key = String(f.key || '').trim();
        if (!/^[A-Za-z0-9]{16,64}$/.test(key)) return flash(res, 'That doesn\'t look like a Steam Web API key.', true);
        try { await steam.changedDates(steamFetch, key, '0'); }
        catch (e) { return flash(res, 'Steam didn\'t accept the key: ' + e.message + ' Nothing was saved.', true); }
        studios.setKey(db, secret, sess.studioId, key);
        startSync(sess.studioId);
        return flash(res, 'Steam is connected. The first sync has started; refresh in a minute to see your sales.');
      }
      if (p === '/studio/sync') {
        return flash(res, startSync(sess.studioId) ? 'Sync started. Refresh in a minute.' : 'A sync is already running.');
      }
      if (p === '/studio/settings') {
        try { revenue.saveSettings(db, sess.studioId, f); } catch (e) { return flash(res, e.message, true); }
        return flash(res, 'Settings saved.');
      }
      if (p === '/studio/deal') {
        try { payouts.saveDeal(db, sess.studioId, f); } catch (e) { return flash(res, e.message, true, '/studio/team'); }
        return flash(res, 'Saved.', false, '/studio/team');
      }
      if (p === '/studio/team/add') {
        try { team.add(db, sess.studioId, f); } catch (e) { return flash(res, e.message, true, '/studio/team'); }
        return flash(res, 'Added ' + String(f.name || '').trim().slice(0, 80) + '.', false, '/studio/team');
      }
      const tm = p.match(/^\/studio\/team\/(\d+)(\/link|\/delete)?$/);
      if (tm) {
        const member = team.get(db, sess.studioId, tm[1]);
        if (!member) return flash(res, 'That person isn\'t on your team.', true, '/studio/team');
        if (tm[2] === '/delete') { team.remove(db, sess.studioId, member.id); return flash(res, 'Removed ' + member.name + '.', false, '/studio/team'); }
        if (tm[2] === '/link') { team.newLink(db, secret, member); return flash(res, 'New private link made for ' + member.name + '. Open "Private statements link" to copy it.', false, '/studio/team'); }
        try { team.update(db, sess.studioId, member.id, f); } catch (e) { return flash(res, e.message, true, '/studio/team'); }
        return flash(res, 'Saved ' + String(f.name || '').trim().slice(0, 80) + '.', false, '/studio/team');
      }
      const sm = p.match(/^\/studio\/payouts\/(\d{4}-\d{2})\/(send|paid\/(\d+))$/);
      if (sm) {
        const back = '/studio/payouts/' + sm[1];
        if (sm[2] === 'send') {
          if (!f.confirm) return flash(res, 'Tick "I checked these amounts" first.', true, back);
          let r;
          try { r = await payouts.sendMonth(db, secret, sess.studioId, sm[1], { baseUrl: config.baseUrl, send, studio: studioOf(sess) }); }
          catch (e) { return flash(res, e.message, true, back); }
          const parts = [];
          if (r.sent.length) parts.push('Sent to ' + r.sent.join(', ') + '.');
          if (r.failed.length) parts.push('Couldn\'t email ' + r.failed.join(', ') + '; try again in a minute.');
          if (r.skipped.length) parts.push('No email for ' + r.skipped.join(', ') + '.');
          return flash(res, parts.join(' ') || 'Nothing new to send.', !!r.failed.length || !r.sent.length, back);
        }
        try { payouts.markPaid(db, sess.studioId, sm[3], sm[1], f); } catch (e) { return flash(res, e.message, true, back); }
        return flash(res, f.undo ? 'Marked not paid.' : 'Marked paid.', false, back);
      }
      const m = p.match(/^\/studio\/revenue\/(\d{4}-\d{2})$/);
      if (m) {
        try { revenue.saveMonth(db, sess.studioId, m[1], f); } catch (e) { return flash(res, e.message, true); }
        return flash(res, 'Saved.');
      }
      if (p === '/studio/delete') {
        if (String(f.confirm || '').trim() !== 'DELETE') return flash(res, 'Type DELETE in capitals to confirm.', true);
        studios.deleteStudio(db, sess.studioId);
        return html(res, 200, pages.messagePage('Everything is deleted', 'Your account, Steam key and all data are gone from Dioba. You can also revoke the key in Steamworks.', ['Back to dioba.app', '/']),
          { 'Set-Cookie': setCookie('', 0) });
      }
      return html(res, 404, pages.messagePage('Not found', 'That page isn\'t here.', ['Go to Dioba Sync', '/studio/']));
    } catch (e) {
      log.error(e);
      if (!res.headersSent) html(res, 500, pages.messagePage('Something went wrong', 'Please try again. If it keeps happening, email hello@dioba.app.'));
    }
  };
}

// "/studio/login/sent" is a GET after the redirect; served by the GET branch below via a small wrapper
function withSentPage(handler) {
  return (req, res) => {
    if (req.method === 'GET' && new URL(req.url, 'http://local').pathname === '/studio/login/sent') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' });
      return res.end(pages.checkEmailPage());
    }
    return handler(req, res);
  };
}

function configFromEnv(env = process.env) {
  return {
    port: Number(env.PORT || 8790), baseUrl: (env.BASE_URL || 'http://localhost:8790').replace(/\/+$/, ''),
    serverIp: env.SERVER_IP || '', resendKey: env.RESEND_API_KEY || '', mailFrom: env.MAIL_FROM || 'Dioba <login@dioba.app>',
    replyTo: env.MAIL_REPLY_TO || 'hello@dioba.app', devMail: env.DIOBA_DEV_MAIL === '1',
    db: env.DIOBA_APP_DB || '/var/lib/dioba-app/dioba-app.db', secretFile: env.DIOBA_APP_SECRET_FILE || '/etc/dioba-app/secret.key'
  };
}

if (require.main === module) {
  const config = configFromEnv();
  const db = open(config.db);
  const app = withSentPage(createApp({ db, secret: secretLib.loadSecret(config.secretFile), config }));
  http.createServer(app).listen(config.port, '127.0.0.1', () => {
    console.log('Dioba Sync web app on http://127.0.0.1:' + config.port + '/studio/ (' + (config.resendKey ? 'email via Resend' : config.devMail ? 'dev mail: links printed here' : 'EMAIL NOT SET UP') + ')');
  });
}

module.exports = { createApp: (o) => withSentPage(createApp(o)), configFromEnv };
