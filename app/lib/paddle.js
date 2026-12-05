'use strict';
/*
 * Paid plans through Paddle Billing (paddle.com is the merchant of record: it charges, handles VAT and sends invoices).
 *
 *   indie      €19 a month or €190 a year: up to 3 games, 3 logins
 *   studio     €39 a month or €390 a year: up to 10 games, 10 logins
 *   publisher  €99 a month or €990 a year: unlimited games and logins (a safety ceiling of 100 and 50), priority support
 *
 * Extras (Indie and Studio only): one more game for €5 a month or €50 a year, one more login for €3 a month or €30 a year,
 * as extra items on the same Paddle subscription (same billing period as the plan), so they renew and end with it.
 *
 * Founding studios: the first FOUNDING_SPOTS studios to choose a plan get 50% off it for as long as they keep one
 * (PADDLE_DISCOUNT_FOUNDING, a recurring Paddle discount added to their first checkout).
 *
 * A plan's limits only stop a studio from adding more (games, logins); nothing is ever removed.
 *
 * Flow: the owner picks a plan and how often to pay -> we create a Paddle transaction for that price (and remember which
 * studio it's for) -> Paddle sends them to our pay page (/studio/billing/pay?_ptxn=...), where Paddle.js opens the
 * checkout -> after payment Paddle calls our webhook (/studio/paddle/webhook) -> we verify the signature, then ask
 * Paddle's API for the subscription's current state (events can arrive in any order) and save it. A studio that pays
 * can switch plans: we change the subscription's price through the API, prorated at once.
 *
 * Nothing is charged or blocked until it's configured (PADDLE_* in /etc/dioba-app/app.env), and studios marked free
 * (every beta studio) never need a plan. BILLING_REQUIRED=1 makes studios without a plan or free mark read-only.
 */
const crypto = require('node:crypto');

const PLANS = {
  indie: { name: 'Indie', games: 3, logins: 3, extras: true, prices: { monthly: '€19 a month', yearly: '€190 a year' }, founding: { monthly: '€9.50 a month', yearly: '€95 a year' }, note: 'Up to 3 games, 3 logins' },
  studio: { name: 'Studio', games: 10, logins: 10, extras: true, prices: { monthly: '€39 a month', yearly: '€390 a year' }, founding: { monthly: '€19.50 a month', yearly: '€195 a year' }, note: 'Up to 10 games, 10 logins' },
  publisher: { name: 'Publisher', games: 100, logins: 50, prices: { monthly: '€99 a month', yearly: '€990 a year' }, founding: { monthly: '€49.50 a month', yearly: '€495 a year' }, note: 'Unlimited games and logins, priority support' }
};
// Founding studios: the first 10 to choose a plan get 50% off it (a recurring Paddle discount) for as long as they keep one
const EXTRAS = {
  game: { name: 'extra game', prices: { monthly: '€5 a month', yearly: '€50 a year' }, founding: { monthly: '€2.50 a month', yearly: '€25 a year' } },
  login: { name: 'extra login', prices: { monthly: '€3 a month', yearly: '€30 a year' }, founding: { monthly: '€1.50 a month', yearly: '€15 a year' } }
};
const MAX_EXTRA = 20;
const extraPrice = (kind, period, founding) => EXTRAS[kind][founding ? 'founding' : 'prices'][period] || '';
const FREE_LIMITS = { games: 20, logins: 10 };          // beta studios (and demos): the limits from before plans
const FOUNDING_SPOTS = 10;
const LIVE = ['active', 'trialing', 'past_due'];       // statuses that keep a studio working (past_due: Paddle is retrying)
const TOLERANCE_MS = 5000;                              // Paddle's recommended limit for a webhook's age
const CHOICE = /^(indie|studio|publisher):(monthly|yearly)$/;

function config(env = process.env) {
  const sandbox = (env.PADDLE_ENV || 'sandbox') !== 'production';
  return {
    sandbox,
    apiBase: sandbox ? 'https://sandbox-api.paddle.com' : 'https://api.paddle.com',
    apiKey: env.PADDLE_API_KEY || '',
    clientToken: env.PADDLE_CLIENT_TOKEN || '',
    webhookSecret: env.PADDLE_WEBHOOK_SECRET || '',
    foundingDiscount: /^dsc_[a-z\d]+$/.test(env.PADDLE_DISCOUNT_FOUNDING || '') ? env.PADDLE_DISCOUNT_FOUNDING : '',   // 50% off, recurring
    // Paddle price IDs, one per plan and billing period ("plan:period")
    prices: {
      'indie:monthly': env.PADDLE_PRICE_INDIE_MONTHLY || env.PADDLE_PRICE_MONTHLY || '',
      'indie:yearly': env.PADDLE_PRICE_INDIE_YEARLY || '',
      'studio:monthly': env.PADDLE_PRICE_STUDIO_MONTHLY || '',
      'studio:yearly': env.PADDLE_PRICE_STUDIO_YEARLY || '',
      'publisher:monthly': env.PADDLE_PRICE_PUBLISHER_MONTHLY || '',
      'publisher:yearly': env.PADDLE_PRICE_PUBLISHER_YEARLY || ''
    },
    // Extras, per billing period ("game:monthly", ...)
    extras: {
      'game:monthly': env.PADDLE_PRICE_EXTRA_GAME_MONTHLY || '', 'game:yearly': env.PADDLE_PRICE_EXTRA_GAME_YEARLY || '',
      'login:monthly': env.PADDLE_PRICE_EXTRA_LOGIN_MONTHLY || '', 'login:yearly': env.PADDLE_PRICE_EXTRA_LOGIN_YEARLY || ''
    },
    required: env.BILLING_REQUIRED === '1'
  };
}

const ready = (cfg) => !!(cfg && cfg.apiKey && cfg.clientToken && cfg.webhookSecret && Object.values(cfg.prices || {}).some(Boolean));
/** "plan:period" for a Paddle price ID, or null. */
const choiceOfPrice = (cfg, priceId) => Object.keys(cfg.prices).find((k) => cfg.prices[k] && cfg.prices[k] === priceId) || null;

async function api(cfg, fetchImpl, method, path, body) {
  const res = await fetchImpl(cfg.apiBase + path, {
    method, headers: { Authorization: 'Bearer ' + cfg.apiKey, 'Content-Type': 'application/json', 'Paddle-Version': '1' },
    body: body ? JSON.stringify(body) : undefined
  });
  let json = null;
  try { json = await res.json(); } catch (e) { /* not JSON */ }
  if (!res.ok) throw new Error('Paddle answered HTTP ' + res.status + (json && json.error && json.error.detail ? ': ' + String(json.error.detail).slice(0, 200) : '') + '.');
  return json && json.data;
}

/** The studio's plan: whether it may change things, what it may add, and what to offer. */
function status(db, cfg, studio) {
  const sub = db.prepare('SELECT * FROM subscriptions WHERE studio_id = ?').get(studio.id) || null;
  const live = !!(sub && LIVE.includes(sub.status));
  const free = !!studio.free || !!studio.demo_until;
  const taken = db.prepare(`SELECT COUNT(*) AS n FROM subscriptions WHERE founding = 1 AND status IN ('active', 'trialing', 'past_due')`).get().n;
  const offered = (k) => cfg && cfg.prices[k];
  const plan = live && PLANS[sub.plan];
  const xg = plan && plan.extras ? (sub.extra_games || 0) : 0, xl = plan && plan.extras ? (sub.extra_logins || 0) : 0;
  const limits = plan ? { games: plan.games + xg, logins: plan.logins + xl, plan: plan.name, extraGames: xg, extraLogins: xl } : Object.assign({ plan: null, extraGames: 0, extraLogins: 0 }, FREE_LIMITS);
  const ex = (cfg && cfg.extras) || {};
  const extrasReady = !!(plan && plan.extras && ex['game:' + sub.billing_period] && ex['login:' + sub.billing_period]);
  return {
    configured: ready(cfg), required: !!(cfg && cfg.required), free, sub, live, limits,
    locked: !!(cfg && cfg.required && ready(cfg) && !free && !live),
    foundingLeft: Math.max(0, FOUNDING_SPOTS - taken),
    founding: !!(live && sub.founding),                                        // this studio has the founding discount
    foundingOpen: !!(cfg && cfg.foundingDiscount) && taken < FOUNDING_SPOTS,    // a new plan would get it
    extrasReady,                                                               // the plan can have extra games and logins
    extraPrices: extrasReady ? { game: extraPrice('game', sub.billing_period, live && sub.founding), login: extraPrice('login', sub.billing_period, live && sub.founding) } : null,
    offers: Object.keys(cfg ? cfg.prices : {}).filter(offered)
  };
}

/**
 * Whether the studio may add one more game or login under its plan. Returns null when it may, or the message to show.
 * (Free beta studios and demos keep the limits from before plans.)
 */
function blocks(db, cfg, studio, what) {
  const st = status(db, cfg, studio);
  const have = what === 'games' ? db.prepare('SELECT COUNT(*) AS n FROM games WHERE studio_id = ?').get(studio.id).n
    : db.prepare('SELECT COUNT(*) AS n FROM studio_people WHERE studio_id = ?').get(studio.id).n;
  const max = st.limits[what];
  if (have < max) return null;
  const noun = what === 'games' ? (max === 1 ? 'game' : 'games') : (max === 1 ? 'login' : 'logins');
  const bigger = Object.keys(PLANS).filter((k) => PLANS[k][what] > max).map((k) => PLANS[k].name)[0];
  const kind = what === 'games' ? 'game' : 'login';
  const x = what === 'games' ? st.limits.extraGames : st.limits.extraLogins;
  const head = (st.limits.plan ? 'The ' + st.limits.plan + ' plan' + (x ? ' with ' + x + ' extra' : '') + ' includes ' : 'This studio can have ') + max + ' ' + noun + '.';
  if (!st.limits.plan) return head;
  if (st.extrasReady && x < MAX_EXTRA) return head + ' Add an extra ' + kind + ' for ' + st.extraPrices[kind] + ' under Plan in Settings' + (bigger ? ', or change to the ' + bigger + ' plan.' : '.');
  return head + (bigger ? ' The ' + bigger + ' plan allows more: change it under Plan in Settings.' : '');
}

/** Starts a checkout for "plan:period": a Paddle transaction for that price, remembered for the studio. Returns the URL to send the owner to. */
async function startCheckout(db, cfg, fetchImpl, studio, choice, baseUrl) {
  if (!ready(cfg)) throw new Error('Plans aren\'t available yet.');
  if (!CHOICE.test(choice || '')) throw new Error('That plan isn\'t available.');
  const st = status(db, cfg, studio);
  if (st.live) throw new Error('This studio already has a plan. Change it under Plan, or use "Manage billing".');
  if (!st.offers.includes(choice)) throw new Error('That plan isn\'t available.');
  const [plan, period] = choice.split(':');
  const body = {
    items: [{ price_id: cfg.prices[choice], quantity: 1 }],
    custom_data: { studio_id: String(studio.id), plan, period },
    checkout: { url: baseUrl + '/studio/billing/pay' }
  };
  if (st.foundingOpen) body.discount_id = cfg.foundingDiscount;           // one of the first 10: 50% off, kept on renewals
  const txn = await api(cfg, fetchImpl, 'POST', '/transactions', body);
  if (!txn || !/^txn_[a-z\d]+$/.test(txn.id || '')) throw new Error('Paddle didn\'t start a checkout. Try again in a minute.');
  db.prepare('INSERT OR REPLACE INTO checkouts (transaction_id, studio_id, plan, created_at) VALUES (?, ?, ?, ?)').run(txn.id, studio.id, choice, new Date().toISOString());
  return (txn.checkout && txn.checkout.url) || (baseUrl + '/studio/billing/pay?_ptxn=' + txn.id);
}

/** Saves a subscription for a studio, as Paddle's API reports it. */
function save(db, cfg, studioId, sub) {
  const item = (sub.items || []).find((i) => i.price && choiceOfPrice(cfg, i.price.id));
  const choice = item ? choiceOfPrice(cfg, item.price.id) : null;
  const founding = !!(cfg.foundingDiscount && sub.discount && sub.discount.id === cfg.foundingDiscount) ? 1 : 0;
  // Extras are items with the extra game or extra login price; their quantity is how many
  const ex = cfg.extras || {};
  const qty = (kind) => (sub.items || []).filter((i) => i.price && ['monthly', 'yearly'].some((p) => ex[kind + ':' + p] && ex[kind + ':' + p] === i.price.id))
    .reduce((n, i) => n + Math.max(0, Math.floor(Number(i.quantity) || 0)), 0);
  db.prepare(`INSERT INTO subscriptions (studio_id, paddle_subscription_id, paddle_customer_id, plan, billing_period, founding, extra_games, extra_logins, status, period_ends_at, scheduled_change, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(studio_id) DO UPDATE SET paddle_subscription_id = excluded.paddle_subscription_id,
    paddle_customer_id = excluded.paddle_customer_id, plan = excluded.plan, billing_period = excluded.billing_period, founding = excluded.founding,
    extra_games = excluded.extra_games, extra_logins = excluded.extra_logins, status = excluded.status,
    period_ends_at = excluded.period_ends_at, scheduled_change = excluded.scheduled_change, updated_at = excluded.updated_at`)
    .run(studioId, sub.id, sub.customer_id || null, choice ? choice.split(':')[0] : null, choice ? choice.split(':')[1] : null, founding, qty('game'), qty('login'), String(sub.status || ''),
      (sub.current_billing_period && sub.current_billing_period.ends_at) || null,
      sub.scheduled_change ? sub.scheduled_change.action + ' ' + (sub.scheduled_change.effective_at || '') : null, new Date().toISOString());
}

/**
 * Switches a paying studio to another plan or billing period, prorated at once (Paddle charges or credits the difference).
 * A founding studio keeps its discount: it belongs to the subscription, which a plan change doesn't replace.
 */
/**
 * Checks a change of plan and/or extras. extras = { games, logins } to set them; without it a plan change keeps the
 * studio's extras (and drops them on a plan without extras). Returns the status and the extras after the change.
 */
function checkChange(db, cfg, studio, choice, extras) {
  const st = status(db, cfg, studio);
  if (!st.live) throw new Error('This studio has no plan to change yet.');
  if (!CHOICE.test(choice || '') || !cfg.prices[choice]) throw new Error('That plan isn\'t available.');
  const [planKey, period] = choice.split(':');
  const plan = PLANS[planKey];
  let games = 0, logins = 0;
  if (plan.extras) {
    games = extras ? extras.games : (st.sub.extra_games || 0);
    logins = extras ? extras.logins : (st.sub.extra_logins || 0);
    if (![games, logins].every((n) => Number.isInteger(n) && n >= 0 && n <= MAX_EXTRA)) throw new Error('Choose between 0 and ' + MAX_EXTRA + ' extra games and extra logins.');
    const ex = cfg.extras || {};
    if ((games && !ex['game:' + period]) || (logins && !ex['login:' + period])) throw new Error('Extras aren\'t available yet.');
  } else if (extras && (extras.games || extras.logins)) throw new Error('The ' + plan.name + ' plan has no extras: its games and logins are unlimited.');
  const same = st.sub.plan + ':' + st.sub.billing_period === choice;
  const before = { games: st.sub.extra_games || 0, logins: st.sub.extra_logins || 0 };
  if (same && games === before.games && logins === before.logins) throw new Error(extras ? 'Those are already this studio\'s extras.' : 'That\'s already this studio\'s plan.');
  return { st, same, before, after: { games, logins } };
}
/** The subscription's items for a plan and its extras (in the plan's billing period). */
function itemsFor(cfg, choice, games, logins) {
  const period = choice.split(':')[1];
  const items = [{ price_id: cfg.prices[choice], quantity: 1 }];
  if (games) items.push({ price_id: cfg.extras['game:' + period], quantity: games });
  if (logins) items.push({ price_id: cfg.extras['login:' + period], quantity: logins });
  return items;
}
const changeBody = (cfg, choice, c) => ({ items: itemsFor(cfg, choice, c.after.games, c.after.logins), proration_billing_mode: 'prorated_immediately' });

/**
 * What a plan change would cost, from Paddle's preview. Changes nothing. Returns the plan's name, what is charged or credited
 * now (amounts in cents, as Paddle gives them), the next regular payment and its date, and the current "plan:period".
 */
async function previewChange(db, cfg, fetchImpl, studio, choice, extras) {
  const c = checkChange(db, cfg, studio, choice, extras), st = c.st;
  const p = await api(cfg, fetchImpl, 'PATCH', '/subscriptions/' + st.sub.paddle_subscription_id + '/preview', changeBody(cfg, choice, c)) || {};
  const r = (p.update_summary && p.update_summary.result) || {};
  const next = p.next_transaction || {};
  const totals = (next.details && next.details.totals) || {};
  const cur = (c) => (/^[A-Z]{3}$/.test(c || '') ? c : (/^[A-Z]{3}$/.test(p.currency_code || '') ? p.currency_code : 'EUR'));
  return {
    name: PLANS[choice.split(':')[0]].name, current: st.sub.plan + ':' + st.sub.billing_period, same: c.same, extras: { before: c.before, after: c.after },
    founding: st.founding, extrasOnPlan: !!PLANS[choice.split(':')[0]].extras,
    now: { action: r.action === 'credit' ? 'credit' : 'charge', amount: Math.max(0, Number(r.amount) || 0), currency: cur(r.currency_code) },
    next: next.billing_period && next.billing_period.starts_at
      ? { amount: Math.max(0, Number(totals.grand_total || totals.total) || 0), currency: cur(totals.currency_code), date: String(next.billing_period.starts_at) } : null
  };
}

/** Changes plan, after the owner has seen the preview and confirmed: prorated at once (Paddle charges or credits the difference). */
async function changePlan(db, cfg, fetchImpl, studio, choice, extras) {
  const c = checkChange(db, cfg, studio, choice, extras), st = c.st;
  await api(cfg, fetchImpl, 'PATCH', '/subscriptions/' + st.sub.paddle_subscription_id, changeBody(cfg, choice, c));
  save(db, cfg, studio.id, await api(cfg, fetchImpl, 'GET', '/subscriptions/' + st.sub.paddle_subscription_id));
  return PLANS[choice.split(':')[0]].name;
}

/** Checks a webhook's Paddle-Signature header ("ts=...;h1=...", maybe several h1 while a secret is rotated). */
function verify(secret, header, raw, nowMs = Date.now()) {
  if (!secret || !header) return false;
  const parts = String(header).split(';').map((p) => p.trim().split('='));
  const ts = (parts.find((p) => p[0] === 'ts') || [])[1];
  const sigs = parts.filter((p) => p[0] === 'h1').map((p) => p[1]).filter((h) => /^[0-9a-f]{64}$/.test(h || ''));
  if (!/^\d{9,11}$/.test(ts || '') || !sigs.length) return false;
  if (Math.abs(nowMs - Number(ts) * 1000) > TOLERANCE_MS) return false;
  const want = crypto.createHmac('sha256', secret).update(ts + ':').update(raw).digest();
  return sigs.some((h) => crypto.timingSafeEqual(Buffer.from(h, 'hex'), want));
}

/**
 * Handles a verified event. Finds the studio (from our checkouts, the subscription we already know, or custom_data),
 * then saves the subscription's current state as Paddle's API reports it. Returns what happened (for the log and tests).
 */
async function handle(db, cfg, fetchImpl, evt) {
  if (!evt || !evt.event_id || !evt.event_type) return 'ignored';
  if (db.prepare('SELECT 1 FROM billing_events WHERE event_id = ?').get(evt.event_id)) return 'duplicate';
  db.prepare('INSERT INTO billing_events (event_id, event_type, received_at) VALUES (?, ?, ?)').run(evt.event_id, evt.event_type, new Date().toISOString());
  const d = evt.data || {};
  let subId = null, studioId = null;
  if (evt.event_type.startsWith('transaction.')) {
    subId = d.subscription_id || null;
    const c = d.id && db.prepare('SELECT studio_id FROM checkouts WHERE transaction_id = ?').get(d.id);
    if (c) studioId = c.studio_id;
  } else if (evt.event_type.startsWith('subscription.')) {
    subId = d.id || null;
    if (d.transaction_id) { const c = db.prepare('SELECT studio_id FROM checkouts WHERE transaction_id = ?').get(d.transaction_id); if (c) studioId = c.studio_id; }
  } else return 'ignored';
  if (!subId || !/^sub_[a-z\d]+$/.test(subId)) return 'no subscription';
  if (!studioId) { const known = db.prepare('SELECT studio_id FROM subscriptions WHERE paddle_subscription_id = ?').get(subId); if (known) studioId = known.studio_id; }
  if (!studioId && d.custom_data && /^\d+$/.test(String(d.custom_data.studio_id || ''))) studioId = Number(d.custom_data.studio_id);
  if (!studioId || !db.prepare('SELECT 1 FROM studios WHERE id = ?').get(studioId)) return 'no studio';
  const sub = await api(cfg, fetchImpl, 'GET', '/subscriptions/' + subId);         // the current state, whatever the event order
  save(db, cfg, studioId, sub);
  return 'saved ' + sub.status;
}

/** A link to Paddle's customer portal (invoices, payment method, cancel) for the studio's subscription. */
async function portalUrl(db, cfg, fetchImpl, studio) {
  const sub = db.prepare('SELECT * FROM subscriptions WHERE studio_id = ?').get(studio.id);
  if (!sub || !sub.paddle_customer_id) throw new Error('This studio has no plan with Paddle yet.');
  const s = await api(cfg, fetchImpl, 'POST', '/customers/' + sub.paddle_customer_id + '/portal-sessions', { subscription_ids: [sub.paddle_subscription_id] });
  const url = s && s.urls && s.urls.general && s.urls.general.overview;
  if (!/^https:\/\/[a-z0-9.-]*paddle\.com\//.test(url || '')) throw new Error('Paddle didn\'t give a billing link. Try again in a minute.');
  return url;
}

const isChoice = (c) => CHOICE.test(String(c || ''));

module.exports = { isChoice, PLANS, EXTRAS, MAX_EXTRA, extraPrice, FREE_LIMITS, FOUNDING_SPOTS, config, ready, status, blocks, startCheckout, previewChange, changePlan, verify, handle, portalUrl, choiceOfPrice };
