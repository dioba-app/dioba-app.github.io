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
 *
 * Pages: /studio/ (the studio: Steam, games, currency, history, delete everything) and, per game,
 * /studio/games/<id> (revenue and imports), /team, /payouts, /payouts/<month>, /history.
 * /studio/s/<token> is a collaborator's private statements page.
 * /internal/... is for the account tools on dioba.app/admin (the Python admin page) only: nginx never forwards it,
 * and every call needs the shared token from /etc/dioba-app/bridge.token. See lib/admin.js.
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
const pf = require('./lib/pages-finance');
const games = require('./lib/games');
const team = require('./lib/team');
const payouts = require('./lib/payouts');
const imports = require('./lib/imports');
const history = require('./lib/history');
const emails = require('./lib/emails');
const admin = require('./lib/admin');
const demo = require('./lib/demo');
const people = require('./lib/people');
const paddle = require('./lib/paddle');
const signup = require('./lib/signup');
const stores = require('./lib/stores');
const itch = require('./lib/itch');
const epic = require('./lib/epic');
const ps = require('./lib/pages-stores');
const fs = require('node:fs');
const crypto = require('node:crypto');

const MAX_BODY = 32 * 1024;
const MAX_UPLOAD = imports.MAX_FILE + 64 * 1024;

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

/** Builds the request handler. Tests pass fakes for fetchJson (Steam), itchFetch (itch.io: (path, key) => JSON) and mail. */
function createApp({ db, secret, config, fetchJson, itchFetch, mail, paddleFetch, log = console }) {
  const pay = config.paddle || paddle.config({});          // Paddle settings; plans stay off until they're filled in
  const payFetch = paddleFetch || ((u, o) => globalThis.fetch(u, o));
  const steamFetch = fetchJson || ((u) => steam.fetchJson(u));
  const itchGet = itchFetch || ((p, key) => itch.fetchJson(p, key));
  const send = mail || ((msg) => sendMail(config, msg));
  const loginByIp = rateLimiter(10, 3600e3), loginByEmail = rateLimiter(5, 3600e3), demoByIp = rateLimiter(5, 3600e3);
  // Link emails (sign-up, login): at most 10 a day to one address and 200 an hour in all. Over a cap nothing is sent,
  // and the visitor sees the usual "check your email" page, so the caps can't be used to learn which addresses have accounts.
  const mailByAddressDay = rateLimiter(config.mailPerAddressDay || 10, 86400e3), mailSiteHour = rateLimiter(config.mailPerHour || 200, 3600e3);
  const mayMail = (to) => {
    if (mailByAddressDay(String(to)) && mailSiteHour('all')) return true;
    log.error('Link email not sent: the daily cap for this address or the hourly cap for the site was reached.');
    return false;
  };
  // Emails a studio's own actions send (invites, statements, "paid" notes) go to addresses the studio typed in. Caps per
  // studio and per address stop an account from using Dioba to flood someone's inbox or using up Dioba's sending
  // allowance, which would also stop everyone's login links. Login and sign-up links have their own caps above.
  const studioMailDay = rateLimiter(config.studioMailPerDay || 150, 86400e3), recipientMailDay = rateLimiter(config.recipientMailPerDay || 20, 86400e3);
  const CAPPED = 'Dioba has sent as many emails as it allows for today';
  async function sendFor(studio, msg) {
    if (!studioMailDay('studio:' + studio.id) || !recipientMailDay(String(msg.to).toLowerCase())) {
      log.error('Studio ' + studio.id + ': email not sent: the daily cap was reached.');
      const e = new Error(CAPPED + (msg.to ? ' to ' + msg.to : '') + '. Try again tomorrow, or email hello@dioba.app if you need more.');
      e.capped = true; throw e;
    }
    return send(msg);
  }
  // Expired demo studios are deleted every hour (and whenever a new demo starts)
  setInterval(() => { try { demo.cleanup(db); } catch (e) { log.error('Demo cleanup failed: ' + e.message); } }, 3600e3).unref();
  const syncing = new Set(), itchSyncing = new Set();
  const secure = String(config.baseUrl || '').startsWith('https://');
  // On HTTPS the cookie gets the __Host- prefix: browsers then only accept it over HTTPS, for this exact host, with
  // Path=/, so no subdomain or plain-HTTP page can set or overwrite it.
  const COOKIE = secure ? '__Host-dioba_session' : 'dioba_session';
  const OLD_COOKIE = 'dioba_session=; Path=/studio; HttpOnly; SameSite=Lax; Max-Age=0' + (secure ? '; Secure' : '');   // before December 2026

  function cookies(req) {
    const dec = (v) => { try { return decodeURIComponent(v); } catch (e) { return v; } };   // a broken cookie from elsewhere never breaks a page
    return Object.fromEntries(String(req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, dec(v.join('='))]));
  }
  function ip(req) {
    const a = req.socket.remoteAddress || '';
    return (a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1') && req.headers['x-real-ip'] ? String(req.headers['x-real-ip']) : a;
  }
  function raw(req, limit) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      let over = false;
      // Past the limit, keep reading but drop the data, so the browser still gets the "too large" page
      req.on('data', (c) => { if (over) return; size += c.length; if (size > limit) { over = true; chunks.length = 0; } else chunks.push(c); });
      req.on('end', () => (over ? reject(new Error('too large')) : resolve(Buffer.concat(chunks))));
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
  const setCookie = (v, maxAge) => COOKIE + '=' + v + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAge + (secure ? '; Secure' : '');
  const sameOrigin = (req) => {
    const o = req.headers.origin;
    if (!o || o === 'null') return !o;
    try { return new URL(o).host === (req.headers['x-forwarded-host'] || req.headers.host); } catch (e) { return false; }
  };
  // A message shown after a form (?ok= or ?err=) carries a signature made with the server's secret, so only Dioba can
  // write one: a link from someone else can't put their own words ("email us at ...") on a Dioba page.
  const noticeKey = crypto.createHmac('sha256', secret).update('dioba notice v1').digest();
  const noticeSig = (kind, text) => crypto.createHmac('sha256', noticeKey).update(kind + '|' + text).digest('base64url').slice(0, 22);
  const noticeQuery = (text, error) => (error ? 'err=' : 'ok=') + encodeURIComponent(text) + '&n=' + noticeSig(error ? 'err' : 'ok', text);
  const flash = (res, text, error, to = '/studio/') => redirect(res, to + '?' + noticeQuery(text, error));
  const noticeOf = (url) => {
    const kind = url.searchParams.get('err') ? 'err' : url.searchParams.get('ok') ? 'ok' : null;
    if (!kind) return null;
    const text = url.searchParams.get(kind), given = String(url.searchParams.get('n') || ''), want = noticeSig(kind, text);
    if (given.length !== want.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(want))) return null;
    return kind === 'err' ? { text, error: true } : { text };
  };
  /** The logged-in studio, with who is logged in: personId, personEmail and role (owner, editor or viewer). */
  const studioOf = (sess) => {
    const st = db.prepare('SELECT id, name, email, is_test, demo_until, free FROM studios WHERE id = ?').get(sess.studioId);
    if (!st) return st;
    const me = db.prepare('SELECT id, email, role FROM studio_people WHERE id = ? AND studio_id = ?').get(sess.personId, st.id) || { id: null, email: st.email, role: 'viewer' };
    // Without a plan, once plans are required, a studio is read-only for everyone (its owner can still choose a plan)
    const locked = paddle.status(db, pay, st).locked;
    return Object.assign({}, st, { personId: me.id, personEmail: me.email, realRole: me.role, role: locked ? 'viewer' : me.role, locked });
  };
  const notFound = (res, sess) => html(res, 404, pages.messagePage('Not found', 'That page isn\'t here.', ['Go to Dioba Sync', '/studio/'], sess ? { studio: studioOf(sess), csrf: sess.csrf } : {}));

  function startSync(studioId) {
    if (syncing.has(studioId)) return false;
    syncing.add(studioId);
    syncStudio(db, secret, studioId, { fetchJson: steamFetch })
      .catch((e) => log.error('Studio ' + studioId + ': sync failed: ' + e.message))
      .finally(() => syncing.delete(studioId));
    return true;
  }

  /** "Sync now" for itch.io, in the background. syncItch saves its own error (never the key) for the panel. */
  function startItchSync(studioId) {
    if (itchSyncing.has(studioId)) return false;
    itchSyncing.add(studioId);
    Promise.resolve().then(() => itch.syncItch(db, secret, studioId, { fetch: itchGet, log: (m) => (log.info ? log.info('Studio ' + studioId + ': ' + m) : null) }))
      .catch((e) => log.error('Studio ' + studioId + ': itch.io sync failed: ' + e.message))
      .finally(() => itchSyncing.delete(studioId));
    return true;
  }
  /** What the studio home shows about itch.io and Epic (never a key: only its last 4 characters). */
  function storesHome(studioId) {
    const info = stores.keyInfo(db, studioId, 'itch');
    const running = !!(info && info.running_since && Date.parse(info.running_since) > Date.now() - 7200e3);
    return {
      itch: { info, baseline: itch.baseline(db, studioId), syncing: itchSyncing.has(studioId) || running, hasData: stores.hasData(db, studioId, 'itch') },
      epic: { imports: epic.listImports(db, studioId), hasData: stores.hasData(db, studioId, 'epic') }
    };
  }
  /** A game's itch.io / Epic settings for its Revenue page: whether the studio has the store's sales, its products, the game's choice. */
  function gameStores(game) {
    const chosen = stores.gameProducts(db, game), out = {};
    for (const s of stores.OTHER) out[s] = { has: stores.hasData(db, game.studio_id, s), products: stores.products(db, game.studio_id, s), chosen: chosen[s] };
    return out;
  }

  function home(res, sess, url) {
    const studio = studioOf(sess);
    const appNames = {};
    for (const r of db.prepare(`SELECT DISTINCT s.appid, n.name FROM sales s LEFT JOIN steam_names n ON n.studio_id = s.studio_id AND n.kind = 'app' AND n.steam_id = s.appid
      WHERE s.studio_id = ? ORDER BY s.appid`).all(studio.id)) appNames[r.appid] = r.name || 'App';
    html(res, 200, pages.homePage(Object.assign(storesHome(studio.id), {
      studio, csrf: sess.csrf, notice: noticeOf(url), serverIp: config.serverIp || 'this server\'s address',
      key: db.prepare('SELECT key_hint FROM steam_keys WHERE studio_id = ?').get(studio.id),
      state: db.prepare('SELECT * FROM sync_state WHERE studio_id = ?').get(studio.id),
      lastRun: db.prepare('SELECT * FROM sync_runs WHERE studio_id = ? ORDER BY id DESC LIMIT 1').get(studio.id),
      syncing: syncing.has(studio.id) || !!db.prepare("SELECT 1 FROM sync_runs WHERE studio_id = ? AND status = 'running' AND started_at > ?").get(studio.id, new Date(Date.now() - 7200e3).toISOString()),
      games: games.list(db, studio.id), currency: revenue.currency(db, studio.id), appNames, progress: progress(studio.id),
      people: [], roles: people.ROLES
    })));
  }

  function settingsView(res, sess, url) {
    const studio = studioOf(sess);
    html(res, 200, pages.settingsPage({ studio, csrf: sess.csrf, notice: noticeOf(url), currency: revenue.currency(db, studio.id), games: games.list(db, studio.id),
      people: people.list(db, studio.id), roles: people.ROLES, billing: paddle.status(db, pay, studio), plans: paddle.PLANS,
      usage: { games: games.list(db, studio.id).length, logins: people.list(db, studio.id).length } }));
  }
  const NEXT = 'dioba_next';    // where to go after logging in, when a plan button sent someone to log in first
  const nextCookie = (v, maxAge) => NEXT + '=' + encodeURIComponent(v) + '; Path=/studio; HttpOnly; SameSite=Lax; Max-Age=' + maxAge + (secure ? '; Secure' : '');

  /** How far a studio is: has revenue, has people, has sent statements (for the Getting started checklist). */
  function progress(studioId) {
    const one = (sql) => !!db.prepare(sql).get(studioId);
    return {
      revenue: one('SELECT 1 FROM sales WHERE studio_id = ? LIMIT 1') || one('SELECT 1 FROM imports WHERE studio_id = ? LIMIT 1') || one('SELECT 1 FROM store_sales WHERE studio_id = ? LIMIT 1') ||
        one('SELECT 1 FROM revenue_months WHERE studio_id = ? AND (override_cents IS NOT NULL OR other_cents != 0) LIMIT 1'),
      team: one('SELECT 1 FROM team_members WHERE studio_id = ? LIMIT 1'),
      sent: one('SELECT 1 FROM statements WHERE studio_id = ? LIMIT 1')
    };
  }
  /** Whether a studio uses Steam (a key, or synced sales): decides whether Steam's columns and settings show. */
  const usesSteam = (studioId) => !!db.prepare('SELECT 1 FROM steam_keys WHERE studio_id = ?').get(studioId) || !!db.prepare('SELECT 1 FROM sales WHERE studio_id = ? LIMIT 1').get(studioId);

  /** Emails an account its beta invite with a long-lived login link. */
  async function sendInvite(account) {
    const link = config.baseUrl + '/studio/auth?token=' + auth.linkFor(db, account.id, admin.INVITE_HOURS * 60);
    await send(Object.assign({ to: account.email }, emails.invite({ studio: account, link, hours: admin.INVITE_HOURS })));
  }

  /** The shared token for /internal/: from the config (tests) or the token file (the server). Empty = switched off. */
  function bridgeToken() {
    if (config.bridgeToken) return config.bridgeToken;
    try { return fs.readFileSync(config.bridgeTokenFile, 'utf8').trim(); } catch (e) { return ''; }
  }

  /**
   * The account tools for dioba.app/admin, as JSON. Only reachable from this server (nginx doesn't forward /internal/,
   * and anything that came through nginx carries X-Real-IP), and only with the shared token.
   */
  async function bridge(req, res, p) {
    const json = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
    const token = bridgeToken(), given = String(req.headers['x-dioba-bridge'] || '');
    const ok = token.length >= 32 && given.length === token.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(token));
    if (!ok || req.headers['x-real-ip'] || req.headers['x-forwarded-for']) return json(404, { error: 'Not found' });
    const who = 'dioba.app/admin';
    if (req.method === 'GET' && p === '/internal/accounts') {
      return json(200, { accounts: admin.list(db).map((a) => Object.assign({}, a, { can_mail: !admin.noMail(a.email) })), events: admin.events(db, 15) });
    }
    if (req.method !== 'POST') return json(405, { error: 'Not allowed' });
    let f;
    try { f = JSON.parse((await raw(req, MAX_BODY)).toString('utf8') || '{}'); } catch (e) { return json(400, { error: 'That request was not readable.' }); }
    const fail = (msg) => json(400, { error: msg });
    if (p === '/internal/accounts') {
      let a;
      try { a = admin.add(db, f); } catch (e) { return fail(e.message); }
      const done = ['Added ' + a.name + ' (' + a.email + ')' + (a.is_test ? ' as a test account' : '') + '.'];
      if (f.sample) { admin.sampleData(db, a.id, String(f.sample_email || '').trim().toLowerCase()); done.push('Sample data added.'); }
      admin.log(db, who, 'Added ' + (a.is_test ? 'test ' : '') + 'account ' + a.name + ' (' + a.email + ')' + (f.sample ? ' with sample data' : ''));
      if (f.invite) {
        if (admin.noMail(a.email)) done.push('No invite sent: ' + a.email + " can't receive email. Use Login link.");
        else {
          try { await sendInvite(a); done.push('Invite emailed.'); admin.log(db, who, 'Invite emailed to ' + a.email); }
          catch (e) { log.error('Invite email failed: ' + e.message); done.push('The invite email failed: try Send invite again.'); }
        }
      }
      return json(200, { message: done.join(' '), id: a.id });
    }
    if (p === '/internal/tests/delete') {
      const n = admin.removeTests(db);
      admin.log(db, who, 'Deleted ' + n + ' test account(s)');
      return json(200, { message: 'Deleted ' + n + ' test account' + (n === 1 ? '' : 's') + '.' });
    }
    const am = p.match(/^\/internal\/accounts\/(\d+)\/(link|invite|delete)$/);
    if (!am) return json(404, { error: 'Not found' });
    const a = admin.get(db, am[1]);
    if (!a) return fail("That account doesn't exist any more.");
    if (am[2] === 'link') {
      const link = config.baseUrl + '/studio/auth?token=' + auth.linkFor(db, a.id, admin.TEST_LINK_MINUTES);
      admin.log(db, who, 'Made a login link for ' + a.name + ' (' + a.email + ')');
      return json(200, { name: a.name, link, minutes: admin.TEST_LINK_MINUTES });
    }
    if (am[2] === 'invite') {
      if (admin.noMail(a.email)) return fail(a.email + " can't receive email. Use Login link instead.");
      try { await sendInvite(a); } catch (e) { log.error('Invite email failed: ' + e.message); return fail('The invite email failed. Try again in a minute.'); }
      admin.log(db, who, 'Invite emailed to ' + a.email);
      return json(200, { message: 'Invite emailed to ' + a.email + '.' });
    }
    if (!a.is_test && String(f.confirm || '').trim().toLowerCase() !== a.email) return fail("Type the account's email exactly to delete a real account.");
    admin.remove(db, a.id);
    admin.log(db, who, 'Deleted ' + (a.is_test ? 'test ' : '') + 'account ' + a.name + ' (' + a.email + ')');
    return json(200, { message: 'Deleted ' + a.name + '.' });
  }

  function importView(res, sess, game, draft, f, notice) {
    const parsed = imports.parse(draft.content);
    let guess = imports.guess(parsed), preview = null;
    const cur = revenue.currency(db, game.studio_id);
    if (f) {
      const o = imports.options(parsed, f);
      guess = Object.assign({}, f, { date_format: o.date_format, rate: String(o.rate), cut: String(o.cut), filter_col: o.filter_col == null ? '' : String(o.filter_col) });
      preview = imports.totals(parsed, o);
      preview.overlap = imports.overlap(db, game, draft.store, preview.months.map((m) => m.month));
    }
    return html(res, 200, pages.importPage({ studio: studioOf(sess), csrf: sess.csrf, games: games.list(db, sess.studioId), game, draft, parsed, guess, preview, currency: cur, notice }));
  }

  /** An uploaded Epic report's preview. ?col_date=2&... are the studio's own column choices; without them, Dioba's guess. */
  function epicView(res, sess, studio, all, id, url) {
    const draft = epic.getDraft(db, studio.id, id);
    if (!draft) return flash(res, 'That upload has expired. Upload the file again.', true);
    const base = { studio, csrf: sess.csrf, games: all, draft, notice: noticeOf(url) };
    let pv;
    try { pv = epic.preview(draft.content, draft.file_name, ps.colsFrom(Object.fromEntries(url.searchParams)) || undefined); }
    catch (e) { return html(res, 200, ps.epicPreviewPage(Object.assign(base, { error: e.message, header: e.header, cols: e.cols }))); }
    return html(res, 200, ps.epicPreviewPage(Object.assign(base, { pv })));
  }

  return async function handle(req, res) {
    // nginx reads a backslash as an ordinary character and the URL parser as "/", so the two would see different addresses
    if (/\\|%5c/i.test(String(req.url).split('?')[0])) { res.writeHead(400, { 'Content-Type': 'text/plain' }); return res.end('Bad address'); }
    const url = new URL(req.url, 'http://local');
    const p = url.pathname.replace(/\/+$/, '') || '/';
    try {
      if (p === '/studio/health') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
      if (p.startsWith('/internal/')) return await bridge(req, res, p);
      const sess = auth.session(db, cookies(req)[COOKIE]);
      const gm = p.match(/^\/studio\/games\/(\d+)(\/.*)?$/);

      if (req.method === 'GET' || req.method === 'HEAD') {
        if (p === '/studio') return sess ? home(res, sess, url) : redirect(res, '/studio/login');
        if (p === '/studio/login') {
          if (sess) return redirect(res, '/studio/');
          const plan = url.searchParams.get('plan');
          return html(res, 200, pages.loginPage(null, paddle.isChoice(plan) ? paddle.PLANS[plan.split(':')[0]].name : null, paddle.isChoice(plan) ? plan : null));
        }
        // Self-serve sign-up (dioba.app/signup; nginx sends /signup and /signup/... here)
        if (p === '/studio/signup') return redirect(res, '/signup' + url.search);
        if (p === '/signup') {
          const plan = paddle.isChoice(url.searchParams.get('plan')) ? url.searchParams.get('plan') : null;
          if (sess) return redirect(res, plan ? '/studio/plans?choice=' + plan : '/studio/');
          return html(res, 200, pages.signupPage(null, { plan, planName: plan ? paddle.PLANS[plan.split(':')[0]].name : null, required: !!pay.required }));
        }
        if (p === '/signup/sent') return html(res, 200, pages.signupSentPage());
        if (p === '/signup/confirm') return html(res, 200, pages.confirmSignupPage(url.searchParams.get('token') || ''));
        // Where the website's plan buttons lead: log in if needed, then confirm the plan and go to Paddle's checkout
        if (p === '/studio/plans') {
          const choice = url.searchParams.get('choice') || '';
          if (!paddle.isChoice(choice)) return redirect(res, '/#pricing');
          const page = (o) => html(res, 200, pages.planChoicePage(Object.assign({ choice, plans: paddle.PLANS }, o)));
          if (!paddle.ready(pay)) return page({ message: 'Plans open after the beta. Until then Dioba Sync is free for the studios in the beta.', links: [['Reserve a founding spot', '/reserve.html', true], ['Try the demo', '/studio/demo']] });
          if (!sess) return redirect(res, '/studio/login?plan=' + encodeURIComponent(choice), { 'Set-Cookie': nextCookie('/studio/plans?choice=' + choice, 3600) });
          const studio = studioOf(sess), st = paddle.status(db, pay, studio);
          const base = { studio, csrf: sess.csrf };
          if (studio.demo_until) return page(Object.assign(base, { message: 'The demo can\'t buy a plan. With your own account you choose one here.', links: [['Reserve a founding spot', '/reserve.html', true]] }));
          if (studio.realRole !== 'owner') return page(Object.assign(base, { message: 'Only the owner of ' + pages.esc(studio.name) + ' can choose its plan. Ask them, or see your plan in Settings.', links: [['Settings', '/studio/settings']] }));
          if (st.live) return redirect(res, '/studio/settings?' + noticeQuery('You already have a plan. Change it here, under Plan.') + '#plan');
          if (!st.offers.includes(choice)) return page(Object.assign(base, { message: 'That plan isn\'t available.', links: [['Compare plans', '/#pricing', true]] }));
          return page(Object.assign(base, { founding: st.foundingOpen ? { left: st.foundingLeft } : null }));
        }
        // The pay page: Paddle sends the owner here with ?_ptxn=<transaction>, and Paddle.js opens the checkout. Only this
        // page may load Paddle's scripts and frames.
        if (p === '/studio/billing/pay') {
          if (!paddle.ready(pay)) return notFound(res, sess);
          return html(res, 200, pages.payPage({ sandbox: pay.sandbox, token: pay.clientToken, success: config.baseUrl + '/studio/billing/done' }), { 'Content-Security-Policy':
            "default-src 'self'; script-src 'self' https://cdn.paddle.com https://*.paddle.com; frame-src https://*.paddle.com; connect-src 'self' https://*.paddle.com; " +
            "img-src 'self' data: https://*.paddle.com; style-src 'self' 'unsafe-inline' https://*.paddle.com; font-src 'self' https://*.paddle.com; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" });
        }
        if (p === '/studio/billing/done') {
          return html(res, 200, pages.messagePage('Thank you', 'Your payment went through. Paddle emails you the receipt, and your plan shows on the Studio page within a minute.', ['Back to your studio', '/studio/'], sess ? { studio: studioOf(sess), csrf: sess.csrf } : {}));
        }
        if (p === '/studio/demo') {
          const current = sess && studioOf(sess);
          if (current && current.demo_until) return redirect(res, '/studio/');
          return html(res, 200, pages.demoPage({ loggedInAs: current ? current.name : null, hours: demo.DEMO_HOURS }));
        }
        if (p === '/studio/auth') return html(res, 200, pages.confirmLoginPage(url.searchParams.get('token') || ''));
        // A collaborator's private statements link: no login, the link itself is the key. Add /YYYY-MM for one
        // statement, or /YYYY for a year, as a page to print or save as PDF.
        const link = p.match(/^\/studio\/s\/([A-Za-z0-9_-]{1,100})(?:\/(\d{4}-\d{2}|\d{4}))?$/);
        if (link) {
          const member = team.byLink(db, link[1]);
          const gone = pages.messagePage('Link not found', 'This statements link doesn\'t work any more. Ask the studio for a new one.');
          if (!member) return html(res, 404, gone, { 'Referrer-Policy': 'no-referrer' });
          const view = payouts.collaboratorView(db, member);
          const opts = { token: link[1] };
          if (link[2] && link[2].length === 7) opts.month = link[2]; else if (link[2]) opts.year = link[2];
          if ((opts.month || opts.year) && !view.statements.some((s) => s.month === opts.month || (opts.year && s.month.startsWith(opts.year + '-')))) {
            return html(res, 404, pages.messagePage('No statement for that ' + (opts.month ? 'month' : 'year'), 'Open the link from your email to see all your statements.'), { 'Referrer-Policy': 'no-referrer' });
          }
          return html(res, 200, pp.collaboratorPage(view, opts), { 'Referrer-Policy': 'no-referrer' });
        }
        if (!sess) return /^\/studio\/(games|team|payouts|history|settings|finance|finance\.csv|epic)(\/|$)/.test(p) ? redirect(res, '/studio/login') : notFound(res, sess);
        const studio = studioOf(sess), all = games.list(db, studio.id);
        if (p === '/studio/team' || p === '/studio/payouts') return redirect(res, pages.gameUrl(all[0], p.slice(7)));   // addresses from before games
        if (p === '/studio/settings') return settingsView(res, sess, url);
        // Finances: the studio's Steam numbers (viewers too: the page changes nothing), and the same filter's rows as CSV
        if (p === '/studio/finance') return html(res, 200, pf.financePage(pf.view(db, studio, Object.fromEntries(url.searchParams)), { studio, csrf: sess.csrf, games: all }));
        if (p === '/studio/finance.csv') {
          const c = pf.csv(db, studio.id, Object.fromEntries(url.searchParams));
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="' + c.filename + '"',
            'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
          return res.end(c.body);
        }
        if (p === '/studio/history') {
          const entries = history.list(db, studio.id, { before: url.searchParams.get('before') });
          return html(res, 200, pages.historyPage({ studio, csrf: sess.csrf, games: all, entries, gameNames: Object.fromEntries(all.map((g) => [g.id, g.name])),
            more: entries.length === 200 ? entries[entries.length - 1].id : null }));
        }
        const ed = p.match(/^\/studio\/epic\/drafts\/(\d+)$/);
        if (ed) return epicView(res, sess, studio, all, ed[1], url);
        if (!gm) return notFound(res, sess);
        const game = games.get(db, studio.id, gm[1]);
        if (!game) return notFound(res, sess);
        const rest = gm[2] || '', common = { studio, csrf: sess.csrf, games: all, game, notice: noticeOf(url) };
        if (rest === '') return html(res, 200, pages.gamePage(Object.assign(common, { settings: revenue.settings(db, game), revenue: revenue.rows(db, game), imports: imports.list(db, game), steam: usesSteam(studio.id),
          stores: gameStores(game), storeSkipped: revenue.storeSkipped(db, game), storeOverlap: revenue.storeOverlap(db, game) })));
        if (rest === '/team') {
          const members = team.list(db, game.id), links = {};
          // Private links work without a login, so viewers don't get them
          if (studio.role !== 'viewer') for (const m of members) if (m.link_enc) links[m.id] = config.baseUrl + '/studio/s/' + team.linkToken(db, secret, m);
          return html(res, 200, pp.teamPage(Object.assign(common, { members, settings: revenue.settings(db, game), links })));
        }
        if (rest === '/payouts') return html(res, 200, pp.payoutsPage(Object.assign(common, { calc: payouts.calc(db, game), sent: payouts.sentFor(db, game) })));
        if (rest === '/history') {
          const entries = history.list(db, studio.id, { gameId: game.id, before: url.searchParams.get('before') });
          return html(res, 200, pages.historyPage(Object.assign(common, { entries, gameNames: Object.fromEntries(all.map((g) => [g.id, g.name])),
            more: entries.length === 200 ? entries[entries.length - 1].id : null })));
        }
        const pm = rest.match(/^\/payouts\/(\d{4}-\d{2})$/);
        if (pm) {
          const view = payouts.monthView(db, game, pm[1]);
          if (view) return html(res, 200, pp.monthPage(Object.assign(common, { view, today: new Date().toISOString().slice(0, 10) })));
        }
        const dm = rest.match(/^\/import\/(\d+)$/);
        if (dm) {
          const draft = imports.getDraft(db, game, dm[1]);
          if (!draft) return flash(res, 'That upload has expired. Upload the file again.', true, pages.gameUrl(game));
          return importView(res, sess, game, draft, null, noticeOf(url));
        }
        return notFound(res, sess);
      }

      // Paddle's webhook: no session or form token; the signature proves it's Paddle. Read before the 32 KB form limit.
      if (req.method === 'POST' && p === '/studio/paddle/webhook') {
        let rawBody;
        try { rawBody = await raw(req, 1024 * 1024); } catch (e) { res.writeHead(413); return res.end(); }
        if (!paddle.verify(pay.webhookSecret, req.headers['paddle-signature'], rawBody)) { res.writeHead(401); return res.end('bad signature'); }
        let evt;
        try { evt = JSON.parse(rawBody.toString('utf8')); } catch (e) { res.writeHead(400); return res.end(); }
        try {
          const r = await paddle.handle(db, pay, payFetch, evt);
          log.info ? log.info('Paddle ' + evt.event_type + ': ' + r) : null;
        } catch (e) {
          log.error('Paddle webhook failed: ' + e.message);
          db.prepare('DELETE FROM billing_events WHERE event_id = ?').run(String(evt.event_id || ''));   // Paddle retries; handle it then
          res.writeHead(500); return res.end();
        }
        res.writeHead(200); return res.end('ok');
      }
      if (req.method !== 'POST') return html(res, 405, pages.messagePage('Not allowed', 'That page can\'t be opened this way.', ['Go to Dioba Sync', '/studio/']), { Allow: 'GET, HEAD, POST' });
      if (!sameOrigin(req)) return html(res, 403, pages.messagePage('Not allowed', 'That form came from another site.'));
      const isUpload = (!!gm && gm[2] === '/import') || p === '/studio/epic/upload';
      let f, upload = null, params = new URLSearchParams();   // params: for fields sent several times (ticked products)
      try {
        const buf = await raw(req, isUpload ? MAX_UPLOAD : MAX_BODY);
        if (isUpload) { const mp = imports.multipart(buf, req.headers['content-type']); f = mp.fields; upload = mp.files.file || null; }
        else { params = new URLSearchParams(buf.toString('utf8')); f = Object.fromEntries(params); }
      } catch (e) {
        return html(res, 413, pages.messagePage('Too large', isUpload ? 'The file is larger than 5 MB. Export a shorter period.' : 'That was more than a form should send.'));
      }

      if (p === '/studio/demo') {   // a new throwaway demo studio for this visitor
        if (!demoByIp(ip(req))) return html(res, 429, pages.messagePage('Too many demos', 'You\'ve started several demos in the last hour. Use the one you have, or try again later.', ['Back to Dioba Sync', '/sync.html']));
        let id;
        try { id = demo.create(db); } catch (e) { log.error('Demo failed: ' + e.message); return html(res, 503, pages.messagePage('The demo is busy', e.message, ['Back to Dioba Sync', '/sync.html'])); }
        const s = auth.consumeLogin(db, auth.linkFor(db, id, 5));
        const g = games.list(db, id)[0];
        return redirect(res, pages.gameUrl(g, '/payouts') + '?' + noticeQuery('These are ' + g.name + '\'s payouts, worked out from its revenue and its team\'s deals. Open a month to see each person\'s statement.'),
          { 'Set-Cookie': setCookie(s.cookie, demo.DEMO_HOURS * 3600) });
      }
      if (p === '/signup') {
        if (String(f.website || '')) return redirect(res, '/signup/sent');                 // the hidden field: only bots fill it in
        const email = String(f.email || '').trim().toLowerCase().slice(0, 254);
        const again = (text) => pages.signupPage({ text, error: true }, { name: f.studio_name, email, plan: paddle.isChoice(f.plan) ? f.plan : null, required: !!pay.required });
        if (!loginByIp(ip(req)) || !loginByEmail(email)) return html(res, 429, again('Too many sign-up requests. Try again in an hour.'));
        let r;
        try { r = signup.start(db, f); } catch (e) { return html(res, 400, again(e.message)); }
        // In the background, like the login email: a new address and a known one answer equally fast
        if (mayMail(r.email)) {
          const m = r.kind === 'login' ? emails.login({ email: r.email, link: config.baseUrl + '/studio/auth?token=' + r.token })
            : emails.signup({ email: r.email, studio: r.name, link: config.baseUrl + '/signup/confirm?token=' + r.token });
          Promise.resolve().then(() => send(Object.assign({ to: r.email }, m))).catch((e) => log.error('Sign-up email failed: ' + e.message));
        }
        return redirect(res, '/signup/sent');                 // the same answer whether or not the address had an account
      }
      if (p === '/signup/confirm') {
        let r;
        try { r = signup.finish(db, String(f.token || '')); } catch (e) { log.error('Sign-up failed: ' + e.message); r = null; }
        if (!r) return html(res, 400, pages.messagePage('That link has expired', 'Sign-up links work once, for 60 minutes. Sign up again to get a new one.', ['Sign up', '/signup']));
        if (r.created) {
          history.add(db, r.studioId, null, r.email, 'Account created', 'signed up on dioba.app');
          // The welcome email: once per new account, so it isn't one of the capped link emails. Sent in the background:
          // a slow mail server never holds up logging in.
          Promise.resolve().then(() => send(Object.assign({ to: r.email }, emails.welcome({ email: r.email, studio: r.name }))))
            .catch((e) => log.error('Welcome email failed: ' + e.message));
        }
        const to = r.plan ? '/studio/plans?choice=' + r.plan : '/studio/';
        return redirect(res, to, { 'Set-Cookie': secure ? [setCookie(r.cookie, auth.SESSION_DAYS * 86400), OLD_COOKIE] : setCookie(r.cookie, auth.SESSION_DAYS * 86400) });
      }
      if (p === '/studio/login') {
        const email = String(f.email || '').trim().toLowerCase().slice(0, 254);
        if (!loginByIp(ip(req)) || !loginByEmail(email)) return html(res, 429, pages.loginPage({ text: 'Too many login requests. Try again in an hour.', error: true }));
        const t = demo.isDemoEmail(email) ? null : auth.requestLogin(db, email);   // demo studios have no mailbox
        if (t && mayMail(email)) {   // unknown emails get the same page, so nobody can test which studios have accounts
          const link = config.baseUrl + '/studio/auth?token=' + t.token;
          // Sent in the background: waiting for the mail server would make known addresses answer slower than unknown ones
          Promise.resolve().then(() => send(Object.assign({ to: email }, emails.login({ email, link }))))
            .catch((e) => log.error('Login email failed: ' + e.message));
        }
        return redirect(res, '/studio/login/sent');
      }
      if (p === '/studio/auth') {
        const s = auth.consumeLogin(db, String(f.token || ''));
        if (!s) return html(res, 400, pages.messagePage('That link has expired', 'Login links work once, for 15 minutes. Ask for a new one.', ['Get a new link', '/studio/login']));
        // Back to the plan someone was choosing when they had to log in first (only that page, never another address)
        const next = cookies(req)[NEXT] || '';
        const to = /^\/studio\/plans\?choice=(indie|studio|publisher):(monthly|yearly)$/.test(next) ? next : '/studio/';
        const set = [setCookie(s.cookie, auth.SESSION_DAYS * 86400)].concat(secure ? [OLD_COOKIE] : [], next ? [nextCookie('', 0)] : []);
        return redirect(res, to, { 'Set-Cookie': set.length === 1 ? set[0] : set });
      }

      // Everything below needs a session and the form's CSRF token
      if (!sess) return redirect(res, '/studio/login');
      if (String(f.csrf || '') !== sess.csrf) return html(res, 403, pages.messagePage('Form expired', 'Reload the page and try again.', ['Back', '/studio/']));
      const studio = studioOf(sess);
      const who = studio.personEmail;      // History records the person who made each change
      const log_ = (gameId, what, detail) => history.add(db, studio.id, gameId, who, what, detail);

      if (p === '/studio/logout') {
        auth.logout(db, cookies(req)[COOKIE]);
        return redirect(res, '/studio/login', { 'Set-Cookie': setCookie('', 0) });
      }
      // Plans: only the owner buys or manages one, and can, even while the studio is read-only without a plan
      if (p === '/studio/billing/checkout' || p === '/studio/billing/portal' || p === '/studio/billing/change') {
        if (studio.realRole !== 'owner') return flash(res, 'Only the owner of ' + studio.name + ' can choose or change its plan.', true, '/studio/settings');
        if (studio.demo_until) return flash(res, 'The demo can\'t buy a plan.', true, '/studio/settings');
        try {
          if (p === '/studio/billing/portal') return html(res, 200, pages.openBillingPage(await paddle.portalUrl(db, pay, payFetch, studio), { studio, csrf: sess.csrf }));
          const choice = String(f.choice || '');
          // Extras: sent by the Extras box (and carried through the confirm page); a plain plan change keeps them
          const extras = f.extra_games !== undefined || f.extra_logins !== undefined
            ? { games: Number(String(f.extra_games || '0').trim() || 0), logins: Number(String(f.extra_logins || '0').trim() || 0) } : null;
          if (p === '/studio/billing/change' && f.confirm !== '1') {         // first: what it costs, from Paddle; nothing changes yet
            const preview = await paddle.previewChange(db, pay, payFetch, studio, choice, extras);
            return html(res, 200, pages.planChangePage({ studio, csrf: sess.csrf, choice, plans: paddle.PLANS, extrasInfo: paddle.EXTRAS, preview, sendExtras: !!extras }));
          }
          if (p === '/studio/billing/change') {
            const before = paddle.status(db, pay, studio).sub;
            const name = await paddle.changePlan(db, pay, payFetch, studio, choice, extras);
            const after = paddle.status(db, pay, studio).sub;
            const xs = (s) => (s.extra_games || 0) + ' extra game' + ((s.extra_games || 0) === 1 ? '' : 's') + ', ' + (s.extra_logins || 0) + ' extra login' + ((s.extra_logins || 0) === 1 ? '' : 's');
            if (before.plan + ':' + before.billing_period === choice) {
              log_(null, 'Extras changed', xs(before) + ' → ' + xs(after));
              return flash(res, 'Extras saved: ' + xs(after) + '. Paddle charges or credits the difference and emails you the invoice.', false, '/studio/settings');
            }
            log_(null, 'Plan changed', name + ', ' + choice.split(':')[1] + (after.extra_games || after.extra_logins ? ', ' + xs(after) : ''));
            return flash(res, 'Changed to the ' + name + ' plan. Paddle charges or credits the difference and emails you the invoice.', false, '/studio/settings');
          }
          const url = await paddle.startCheckout(db, pay, payFetch, studio, choice, config.baseUrl);
          log_(null, 'Checkout started', paddle.PLANS[choice.split(':')[0]].name + ' plan, ' + choice.split(':')[1]);
          return redirect(res, url);
        } catch (e) { log.error('Paddle: ' + e.message); return flash(res, e.message, true, '/studio/settings'); }
      }
      if (studio.locked) return flash(res, studio.name + ' is read-only until it has a plan. ' + (studio.realRole === 'owner' ? 'Choose one under Plan below.' : 'Ask its owner to choose one.'), true, '/studio/settings');
      // Roles: viewers change nothing; only the owner manages people and deletes the studio
      if (!people.can(studio.role, 'change')) return flash(res, 'You can see everything in ' + studio.name + ', but only its editors and owner can change things.', true, '/studio/settings');
      if ((p === '/studio/delete' || p.startsWith('/studio/people/')) && !people.can(studio.role, 'manage')) {
        return flash(res, 'Only the owner of ' + studio.name + ' can do that.', true, '/studio/settings');
      }
      if (p === '/studio/people/invite' && !studio.demo_until) {
        const over = paddle.blocks(db, pay, studio, 'logins');
        if (over) return flash(res, over, true, '/studio/settings');
      }
      if (p === '/studio/people/invite') {
        if (studio.demo_until) return flash(res, 'The demo can\'t invite people. With your own account, you can invite editors and viewers here.', true, '/studio/settings');
        let person;
        try { person = people.invite(db, studio.id, f, studio.personEmail); } catch (e) { return flash(res, e.message, true, '/studio/settings'); }
        log_(null, 'Person invited: ' + person.email, people.ROLES[person.role]);
        const link = config.baseUrl + '/studio/auth?token=' + auth.linkFor(db, studio.id, admin.INVITE_HOURS * 60, Date.now(), person.id);
        try {
          await sendFor(studio, Object.assign({ to: person.email, replyTo: studio.personEmail }, emails.memberInvite({ studio, by: studio.personEmail, role: person.role, link, hours: admin.INVITE_HOURS })));
        } catch (e) { log.error('Invite email failed: ' + e.message); return flash(res, 'Added ' + person.email + ', but ' + (e.capped ? e.message.charAt(0).toLowerCase() + e.message.slice(1) : 'the invite email failed.') + ' They can log in at dioba.app/studio/login with that address.', true, '/studio/settings'); }
        return flash(res, 'Invited ' + person.email + ' as ' + people.ROLES[person.role].toLowerCase() + '. They got an email with a login link.', false, '/studio/settings');
      }
      const pe = p.match(/^\/studio\/people\/(\d+)\/(role|remove)$/);
      if (pe) {
        let r;
        try { r = pe[2] === 'role' ? people.setRole(db, studio.id, pe[1], String(f.role || '')) : people.remove(db, studio.id, pe[1]); }
        catch (e) { return flash(res, e.message, true, '/studio/settings'); }
        if (pe[2] === 'role') { log_(null, 'Role changed: ' + r.email, people.ROLES[r.role]); return flash(res, r.email + ' is now ' + people.ROLES[r.role].toLowerCase() + '.', false, '/studio/settings'); }
        log_(null, 'Person removed: ' + r.email, 'logged out, and their login links stopped working');
        return flash(res, 'Removed ' + r.email + '. They were logged out.', false, '/studio/settings');
      }
      if (studio.demo_until && (p === '/studio/steam/key' || p === '/studio/sync')) {
        return flash(res, 'The demo can\'t connect to Steam. With your own account, Dioba imports your Steam sales every day.', true);
      }
      // The demo can import Epic reports (local data, like its CSV imports) but never connects a store with a key
      if (studio.demo_until && p.startsWith('/studio/itch/')) {
        return flash(res, 'The demo can\'t connect to itch.io. With your own account, Dioba saves your itch.io sales every day.', true);
      }
      if (p === '/studio/welcome') {   // the first-run step: name the first game and pick the currency
        const first = games.list(db, studio.id)[0];
        let name;
        try { name = games.rename(db, first, f.name); } catch (e) { return flash(res, e.message, true); }
        const cur = String(f.currency || '').trim().slice(0, 4);
        if (cur) db.prepare('UPDATE studio_settings SET currency = ? WHERE studio_id = ?').run(cur, studio.id);
        log_(first.id, 'Game named', name + (cur ? ', paid in ' + cur : ''));
        return flash(res, 'Saved. Next: add ' + name + '\'s revenue: type a month, or import a sales report.', false, pages.gameUrl(first));
      }
      if (p === '/studio/steam/key') {
        const key = String(f.key || '').trim();
        if (!/^[A-Za-z0-9]{16,64}$/.test(key)) return flash(res, 'That doesn\'t look like a Steam Web API key.', true);
        try { await steam.changedDates(steamFetch, key, '0'); }
        catch (e) { return flash(res, 'Steam didn\'t accept the key: ' + e.message + ' Nothing was saved.', true); }
        const had = !!db.prepare('SELECT 1 FROM steam_keys WHERE studio_id = ?').get(studio.id);
        studios.setKey(db, secret, studio.id, key);
        log_(null, had ? 'Steam key replaced' : 'Steam connected', 'key ending in ' + key.slice(-4));
        startSync(studio.id);
        return flash(res, 'Steam is connected. The first sync has started; refresh in a minute to see your sales.');
      }
      if (p === '/studio/sync') {
        return flash(res, startSync(studio.id) ? 'Sync started. Refresh in a minute.' : 'A sync is already running.');
      }
      // ---------- itch.io: connect with an API key (checked with itch.io first), sync, disconnect ----------
      if (p === '/studio/itch/key') {
        const key = String(f.key || '').trim();
        if (!/^[\x21-\x7e]{16,200}$/.test(key)) return flash(res, 'That doesn\'t look like an itch.io API key. Copy the whole key from itch.io/user/settings/api-keys.', true);
        let found;
        // The key never goes into a message, a log or the history: only its last 4 characters
        try { found = await itch.check(itchGet, key); }
        catch (e) { return flash(res, String(e.message || 'itch.io didn\'t answer.').split(key).join('…') + ' Nothing was saved.', true); }
        const had = !!stores.keyInfo(db, studio.id, 'itch');
        stores.setKey(db, secret, studio.id, 'itch', key);
        log_(null, had ? 'itch.io key replaced' : 'itch.io connected', 'key ending in ' + key.slice(-4));
        startItchSync(studio.id);
        const n = found && Number(found.games);
        return flash(res, 'itch.io is connected' + (Number.isFinite(n) ? ' (' + n + ' game' + (n === 1 ? '' : 's') + ' found)' : '') + '. The first sync has started: it sets the starting point, and sales count from then on.');
      }
      if (p === '/studio/itch/sync') {
        if (!stores.keyInfo(db, studio.id, 'itch')) return flash(res, 'Connect itch.io first.', true);
        return flash(res, startItchSync(studio.id) ? 'itch.io sync started. Refresh in a minute.' : 'An itch.io sync is already running.');
      }
      if (p === '/studio/itch/disconnect') {
        const had = stores.removeKey(db, studio.id, 'itch');
        const n = f.delete_data ? stores.deleteData(db, studio.id, 'itch') : null;
        if (!had && n == null) return flash(res, 'itch.io isn\'t connected.', true);
        if (had) log_(null, 'itch.io disconnected', n == null ? 'its saved sales were kept' : 'with its ' + n + ' saved sales row(s)');
        else log_(null, 'itch.io sales deleted', n + ' row(s)');
        return flash(res, (had ? 'itch.io is disconnected. ' : '') + (n == null ? 'The itch.io sales Dioba saved are kept.' : 'The itch.io sales Dioba saved are deleted.') +
          (had ? ' You can also revoke the key on itch.io.' : ''));
      }
      // ---------- Epic Games Store: upload a report, check the preview, import; delete an import ----------
      if (p === '/studio/epic/upload') {
        let id;
        try { id = epic.createDraft(db, studio.id, upload && upload.filename, upload && upload.data); } catch (e) { return flash(res, e.message, true); }
        return redirect(res, '/studio/epic/drafts/' + id);
      }
      const ec = p.match(/^\/studio\/epic\/drafts\/(\d+)\/confirm$/);
      if (ec) {
        const draft = epic.getDraft(db, studio.id, ec[1]);
        if (!draft) return flash(res, 'That upload has expired. Upload the file again.', true);
        let r;
        try { r = epic.confirm(db, studio.id, draft, ps.colsFrom(f) || undefined, who); }
        catch (e) { return flash(res, e.message, true, '/studio/epic/drafts/' + draft.id); }
        const dates = r.first + (r.last && r.last !== r.first ? ' to ' + r.last : '');
        log_(null, 'Epic Games Store report imported', draft.file_name + ': ' + r.rows + ' row(s), ' + dates + (r.replaced ? ', replaced ' + r.replaced + ' earlier row(s)' : ''));
        return flash(res, 'Imported ' + r.rows + ' Epic row(s), ' + dates + '.' + (r.replaced ? ' ' + r.replaced + ' row(s) already imported for those days were replaced.' : ''));
      }
      const ex = p.match(/^\/studio\/epic\/imports\/(\d+)\/delete$/);
      if (ex) {
        const imp = db.prepare("SELECT id, file_name, first_date, last_date FROM store_imports WHERE id = ? AND studio_id = ? AND store = 'epic'").get(Number(ex[1]), studio.id);
        if (!imp) return flash(res, 'That import isn\'t in your studio.', true);
        epic.removeImport(db, studio.id, imp.id);
        log_(null, 'Epic Games Store import deleted', imp.file_name + (imp.first_date ? ', ' + imp.first_date + (imp.last_date !== imp.first_date ? ' to ' + imp.last_date : '') : ''));
        return flash(res, 'Deleted the Epic import ' + imp.file_name + ' and its sales.');
      }
      if (p === '/studio/currency') {
        const before = revenue.currency(db, studio.id);
        const cur = String(f.currency || '').trim().slice(0, 4);
        if (!cur) return flash(res, 'Type a currency, e.g. € or USD.', true);
        db.prepare('UPDATE studio_settings SET currency = ? WHERE studio_id = ?').run(cur, studio.id);
        if (cur !== before) log_(null, 'Currency changed', before + ' → ' + cur);
        return flash(res, 'Saved.', false, '/studio/settings');
      }
      if (p === '/studio/games/add') {
        const over = paddle.blocks(db, pay, studio, 'games');
        if (over) return flash(res, over, true);
        let id;
        try { id = games.add(db, studio.id, f.name); } catch (e) { return flash(res, e.message, true); }
        log_(id, 'Game added', String(f.name).trim().slice(0, 80));
        return flash(res, 'Added. Set its Steam app IDs below so only its sales count.', false, '/studio/games/' + id);
      }
      if (p === '/studio/delete') {
        if (String(f.confirm || '').trim() !== 'DELETE') return flash(res, 'Type DELETE in capitals to confirm.', true, '/studio/settings');
        studios.deleteStudio(db, studio.id);
        return html(res, 200, pages.messagePage('Everything is deleted', 'Your account, Steam key and all data are gone from Dioba. You can also revoke the key in Steamworks.', ['Back to dioba.app', '/']),
          { 'Set-Cookie': setCookie('', 0) });
      }

      // ---------- A game's forms ----------
      if (!gm) return notFound(res, sess);
      const game = games.get(db, studio.id, gm[1]);
      if (!game) return flash(res, 'That game isn\'t in your studio.', true);
      const rest = gm[2] || '';
      const G = (r = '') => pages.gameUrl(game, r);

      if (rest === '/settings') {
        let changed;
        try { changed = revenue.saveSettings(db, game, f); } catch (e) { return flash(res, e.message, true, G()); }
        if (changed.length) log_(game.id, 'Revenue settings changed', changed.join('; '));
        return flash(res, 'Settings saved.', false, G());
      }
      // The Stores panel: itch.io's and Epic's cut, and which of the studio's products are this game's (none ticked = all)
      if (rest === '/products') {
        const changed = [];
        // The cuts are checked before anything is saved; each store's product list is then saved in its own transaction
        try { changed.push(...revenue.saveCuts(db, game, f)); } catch (e) { return flash(res, e.message + ' Nothing was saved.', true, G()); }
        const before = stores.gameProducts(db, game);
        for (const s of stores.OTHER) {
          if (!f[s + '_sent']) continue;
          const known = new Set(stores.products(db, studio.id, s).map((x) => x.id));   // only this studio's products
          const list = stores.setGameProducts(db, game, s, params.getAll(s + '_product').filter((id) => known.has(id)));
          if ((before[s] || []).join('\n') !== list.join('\n')) changed.push(stores.label(s) + ' products: ' + (list.length ? list.join(', ') : 'all'));
        }
        if (changed.length) log_(game.id, 'Store settings changed', changed.join('; '));
        return flash(res, changed.length ? 'Stores saved.' : 'Nothing to save: nothing changed.', false, G());
      }
      if (rest === '/rename') {
        let name;
        try { name = games.rename(db, game, f.name); } catch (e) { return flash(res, e.message, true, G()); }
        if (name !== game.name) log_(game.id, 'Game renamed', game.name + ' → ' + name);
        return flash(res, 'Renamed.', false, G());
      }
      if (rest === '/delete') {
        if (String(f.confirm || '').trim() !== game.name) return flash(res, 'Type the game\'s name exactly to confirm.', true, G());
        try { games.remove(db, game); } catch (e) { return flash(res, e.message, true, G()); }
        log_(game.id, 'Game deleted', game.name + ', with its team, statements and imports');
        return flash(res, 'Deleted ' + game.name + '.');
      }
      // The Revenue page: every month's corrections, checked and saved together ("other.2026-08", "override.2026-08", ...)
      if (rest === '/revenue/save') {
        const FIELDS = ['steam_cut_pct', 'usd_rate', 'other', 'override'];
        const months = [...new Set(Object.keys(f).map((k) => (k.match(/^(?:steam_cut_pct|usd_rate|other|override)\.(\d{4}-\d{2})$/) || [])[1]).filter(Boolean))].sort();
        const changes = [];
        try {
          db.exec('BEGIN');
          try {
            for (const m of months) {
              const row = {};
              for (const k of FIELDS) if (f[k + '.' + m] !== undefined) row[k] = f[k + '.' + m];
              let c;
              try { c = revenue.saveMonth(db, game, m, row); } catch (e) { throw new Error(payouts.monthLabel(m) + ': ' + e.message); }
              if (c) changes.push([m, c]);
            }
            db.exec('COMMIT');
          } catch (e) { db.exec('ROLLBACK'); throw e; }
        } catch (e) { return flash(res, e.message + ' Nothing was saved.', true, G()); }
        for (const [m, c] of changes) log_(game.id, 'Revenue for ' + payouts.monthLabel(m) + ' changed', c);
        return flash(res, !changes.length ? 'Nothing to save: nothing changed.'
          : 'Saved ' + (changes.length === 1 ? payouts.monthLabel(changes[0][0]) : changes.length + ' months') + '.', false, G());
      }
      if (rest === '/revenue/add') {
        let changed;
        try { changed = revenue.addMonth(db, game, f.month, f.amount); } catch (e) { return flash(res, e.message, true, G()); }
        log_(game.id, 'Revenue for ' + payouts.monthLabel(String(f.month).trim()) + ' typed in', 'amount received ' + changed);
        return flash(res, 'Added ' + payouts.monthLabel(String(f.month).trim()) + '.', false, G());
      }
      const rm = rest.match(/^\/revenue\/(\d{4}-\d{2})$/);
      if (rm) {
        let changed;
        try { changed = revenue.saveMonth(db, game, rm[1], f); } catch (e) { return flash(res, e.message, true, G()); }
        if (changed) log_(game.id, 'Revenue for ' + payouts.monthLabel(rm[1]) + ' changed', changed);
        return flash(res, 'Saved.', false, G());
      }
      if (rest === '/import') {
        let id;
        try { id = imports.createDraft(db, game, f.store, upload && upload.filename, upload && upload.data); } catch (e) { return flash(res, e.message, true, G()); }
        return redirect(res, G('/import/' + id));
      }
      const im = rest.match(/^\/import\/(\d+)\/(preview|confirm)$/);
      if (im) {
        const draft = imports.getDraft(db, game, im[1]);
        if (!draft) return flash(res, 'That upload has expired. Upload the file again.', true, G());
        if (im[2] === 'preview') {
          try { return importView(res, sess, game, draft, f, null); }
          catch (e) { return flash(res, e.message, true, G('/import/' + draft.id)); }
        }
        let r;
        try { r = imports.confirm(db, game, draft, imports.options(imports.parse(draft.content), f)); }
        catch (e) { return flash(res, e.message, true, G('/import/' + draft.id)); }
        const cur = revenue.currency(db, studio.id);
        log_(game.id, 'Sales report imported', draft.store + ', ' + draft.file_name + ': ' + r.months.length + ' month(s), ' + pages.money(r.total, cur).replace(/&amp;/g, '&'));
        return flash(res, 'Imported ' + r.months.length + ' month(s) from ' + draft.store + '.', false, G());
      }
      const idm = rest.match(/^\/imports\/(\d+)\/delete$/);
      if (idm) {
        let imp;
        try { imp = imports.remove(db, game, idm[1]); } catch (e) { return flash(res, e.message, true, G()); }
        log_(game.id, 'Import removed', imp.store + ', ' + imp.file_name);
        return flash(res, 'Removed the ' + imp.store + ' import.', false, G());
      }
      if (rest === '/deal') {
        let changed;
        try { changed = games.saveDeal(db, game, f); } catch (e) { return flash(res, e.message, true, G('/team')); }
        if (changed.length) log_(game.id, 'Deal changed', changed.join('; '));
        return flash(res, 'Saved.', false, G('/team'));
      }
      // The Team page: everyone's deal, removals, a new person and recoupment, checked first and saved together
      if (rest === '/team/save') {
        let dealChanged = [], lines = [];
        try {
          const plan = team.planAll(db, game, f);
          db.exec('BEGIN');
          try {
            if (f.advance !== undefined) dealChanged = games.saveDeal(db, game, f);
            lines = team.applyAll(db, game, plan);
            db.exec('COMMIT');
          } catch (e) { db.exec('ROLLBACK'); throw e; }
        } catch (e) { return flash(res, e.message, true, G('/team')); }
        if (dealChanged.length) log_(game.id, 'Deal changed', dealChanged.join('; '));
        for (const [what, detail] of lines) log_(game.id, what, detail);
        const names = (re) => lines.filter((l) => re.test(l[0])).map((l) => l[0].replace(re, ''));
        const list = (a) => a.length > 1 ? a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1] : a[0];
        const added = names(/^Person added: /), removed = names(/^Person removed: /);
        return flash(res, !lines.length && !dealChanged.length ? 'Nothing to save: nothing changed.'
          : 'Saved the team.' + (added.length ? ' Added ' + list(added) + '.' : '') + (removed.length ? ' Removed ' + list(removed) + '.' : ''), false, G('/team'));
      }
      if (rest === '/team/add') {
        let r;
        try { r = team.add(db, game, f); } catch (e) { return flash(res, e.message, true, G('/team')); }
        const name = String(f.name || '').trim().slice(0, 80);
        log_(game.id, 'Person added: ' + name, r.detail);
        return flash(res, 'Added ' + name + '.', false, G('/team'));
      }
      const tm = rest.match(/^\/team\/(\d+)(\/link|\/delete)?$/);
      if (tm) {
        const member = team.get(db, studio.id, tm[1]);
        if (!member || member.game_id !== game.id) return flash(res, 'That person isn\'t on this game\'s team.', true, G('/team'));
        if (tm[2] === '/delete') {
          team.remove(db, member);
          log_(game.id, 'Person removed: ' + member.name, 'with their sent statements and link');
          return flash(res, 'Removed ' + member.name + '.', false, G('/team'));
        }
        if (tm[2] === '/link') {
          team.newLink(db, secret, member);
          log_(game.id, 'New private link: ' + member.name, 'the old link stopped working');
          return flash(res, 'New private link made for ' + member.name + '. Open "Private statements link" to copy it.', false, G('/team'));
        }
        let changed;
        try { changed = team.update(db, member, f); } catch (e) { return flash(res, e.message, true, G('/team')); }
        if (changed.length) log_(game.id, 'Person changed: ' + member.name, changed.join('; '));
        return flash(res, 'Saved ' + String(f.name || '').trim().slice(0, 80) + '.', false, G('/team'));
      }
      const sm = rest.match(/^\/payouts\/(\d{4}-\d{2})\/(send|paid\/(\d+))$/);
      if (sm) {
        const back = G('/payouts/' + sm[1]);
        if (sm[2] === 'send') {
          if (!f.confirm) return flash(res, 'Tick "I checked these amounts" first.', true, back);
          let r, capped = false;
          const capSend = async (m) => { try { return await sendFor(studio, m); } catch (e) { if (e.capped) capped = true; throw e; } };
          // A demo marks statements sent without emailing anyone
          try { r = await payouts.sendMonth(db, secret, game, sm[1], { baseUrl: config.baseUrl, send: studio.demo_until ? async () => ({ demo: true }) : capSend, studio }); }
          catch (e) { return flash(res, e.message, true, back); }
          if (r.sent.length) log_(game.id, 'Statements sent for ' + payouts.monthLabel(sm[1]), r.sent.join(', '));
          const parts = [];
          if (r.sent.length) parts.push('Sent to ' + r.sent.join(', ') + '.');
          if (r.failed.length) parts.push('Couldn\'t email ' + r.failed.join(', ') + (capped ? ': ' + CAPPED + '. Try again tomorrow.' : '; try again in a minute.'));
          if (r.skipped.length) parts.push('No email for ' + r.skipped.join(', ') + '.');
          if (studio.demo_until && r.sent.length) parts.push('(Demo: nothing was emailed. Open a person\'s private link on the Team page to see what they would get.)');
          return flash(res, parts.join(' ') || 'Nothing new to send.', !!r.failed.length || !r.sent.length, back);
        }
        let r;
        try { r = payouts.markPaid(db, game, sm[3], sm[1], f); } catch (e) { return flash(res, e.message, true, back); }
        log_(game.id, 'Marked ' + r.text + ': ' + r.member.name, payouts.monthLabel(sm[1]));
        if (f.undo) return flash(res, 'Marked not paid.', false, back);
        // "Tell them": email the person that it's paid (never from a demo, never to made-up addresses)
        const m = r.member;
        if (!f.notify || !m.email) return flash(res, 'Marked paid.', false, back);
        if (studio.demo_until) return flash(res, 'Marked paid. (Demo: ' + m.name + ' would get an email now; nothing was sent.)', false, back);
        if (admin.noMail(m.email)) return flash(res, 'Marked paid. (' + m.email + ' can\'t receive email, so nothing was sent.)', false, back);
        const st = db.prepare('SELECT * FROM statements WHERE member_id = ? AND month = ?').get(m.id, sm[1]);
        const detail = JSON.parse(st.detail);
        try {
          await sendFor(studio, Object.assign({ to: m.email, replyTo: studio.email }, emails.paid({ studio, member: m, game: game.name, month: sm[1], total: detail.total,
            currency: detail.currency, date: st.paid_at, method: st.paid_method, link: config.baseUrl + '/studio/s/' + team.linkToken(db, secret, m) })));
        } catch (e) { log.error('Paid email failed: ' + e.message); return flash(res, 'Marked paid, but the email to ' + m.name + (e.capped ? ' wasn\'t sent: ' + CAPPED + '.' : ' failed.') + ' They can still see it on their statements page.', true, back); }
        return flash(res, 'Marked paid. ' + m.name + ' got an email.', false, back);
      }
      return notFound(res, sess);
    } catch (e) {
      log.error(e);
      if (!res.headersSent) html(res, 500, pages.messagePage('Something went wrong', 'Please try again. If it keeps happening, email hello@dioba.app.'));
    }
  };
}

// "/studio/login/sent" is a GET after the redirect; served by this small wrapper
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
    replyTo: env.MAIL_REPLY_TO || 'hello@dioba.app', devMail: env.DIOBA_DEV_MAIL === '1', paddle: paddle.config(env),
    db: env.DIOBA_APP_DB || '/var/lib/dioba-app/dioba-app.db', secretFile: env.DIOBA_APP_SECRET_FILE || '/etc/dioba-app/secret.key',
    bridgeTokenFile: env.DIOBA_BRIDGE_TOKEN_FILE || '/etc/dioba-app/bridge.token', bridgeToken: env.DIOBA_BRIDGE_TOKEN || ''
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
