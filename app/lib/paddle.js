'use strict';
/*
 * Paid plans through Paddle Billing (paddle.com is the merchant of record: it charges, handles VAT and sends invoices).
 *
 *   founding  €99 a year, locked for life, for the first FOUNDING_SPOTS studios
 *   monthly   €19 a month
 *
 * Flow: the owner picks a plan -> we create a Paddle transaction for that price (and remember which studio it's for)
 * -> Paddle sends them to our pay page (/studio/billing/pay?_ptxn=...), where Paddle.js opens the checkout -> after
 * payment Paddle calls our webhook (/studio/paddle/webhook) -> we verify the signature, then ask Paddle's API for the
 * subscription's current state (events can arrive in any order) and save it.
 *
 * Nothing is charged or blocked until it's configured (PADDLE_* in /etc/dioba-app/app.env), and studios marked free
 * (every beta studio) never need a plan. BILLING_REQUIRED=1 makes studios without a plan or free mark read-only.
 */
const crypto = require('node:crypto');

const PLANS = {
  founding: { name: 'Founding', price: '€99 a year', note: 'locked for life' },
  monthly: { name: 'Monthly', price: '€19 a month', note: 'cancel any time' }
};
const FOUNDING_SPOTS = 10;
const LIVE = ['active', 'trialing', 'past_due'];       // statuses that keep a studio working (past_due: Paddle is retrying)
const TOLERANCE_MS = 5000;                              // Paddle's recommended limit for a webhook's age

function config(env = process.env) {
  const sandbox = (env.PADDLE_ENV || 'sandbox') !== 'production';
  return {
    sandbox,
    apiBase: sandbox ? 'https://sandbox-api.paddle.com' : 'https://api.paddle.com',
    apiKey: env.PADDLE_API_KEY || '',
    clientToken: env.PADDLE_CLIENT_TOKEN || '',
    webhookSecret: env.PADDLE_WEBHOOK_SECRET || '',
    prices: { founding: env.PADDLE_PRICE_FOUNDING || '', monthly: env.PADDLE_PRICE_MONTHLY || '' },
    required: env.BILLING_REQUIRED === '1'
  };
}

const ready = (cfg) => !!(cfg && cfg.apiKey && cfg.clientToken && cfg.webhookSecret && (cfg.prices.founding || cfg.prices.monthly));
const planOfPrice = (cfg, priceId) => Object.keys(cfg.prices).find((k) => cfg.prices[k] && cfg.prices[k] === priceId) || null;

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

/** The studio's plan: whether it may change things, and what to show. */
function status(db, cfg, studio) {
  const sub = db.prepare('SELECT * FROM subscriptions WHERE studio_id = ?').get(studio.id) || null;
  const live = !!(sub && LIVE.includes(sub.status));
  const free = !!studio.free || !!studio.demo_until;
  const taken = db.prepare(`SELECT COUNT(*) AS n FROM subscriptions WHERE plan = 'founding' AND status IN ('active', 'trialing', 'past_due')`).get().n;
  return {
    configured: ready(cfg), required: !!(cfg && cfg.required), free, sub, live,
    locked: !!(cfg && cfg.required && ready(cfg) && !free && !live),
    foundingLeft: Math.max(0, FOUNDING_SPOTS - taken),
    offers: Object.keys(PLANS).filter((k) => cfg && cfg.prices[k] && (k !== 'founding' || taken < FOUNDING_SPOTS))
  };
}

/** Starts a checkout: a Paddle transaction for the plan's price, remembered for the studio. Returns the URL to send the owner to. */
async function startCheckout(db, cfg, fetchImpl, studio, plan, baseUrl) {
  if (!ready(cfg)) throw new Error('Plans aren\'t available yet.');
  const st = status(db, cfg, studio);
  if (!st.offers.includes(plan)) throw new Error(plan === 'founding' ? 'The founding spots are all taken. The monthly plan is still open.' : 'That plan isn\'t available.');
  if (st.live) throw new Error('This studio already has a plan. Use "Manage billing" to change it.');
  const txn = await api(cfg, fetchImpl, 'POST', '/transactions', {
    items: [{ price_id: cfg.prices[plan], quantity: 1 }],
    custom_data: { studio_id: String(studio.id), plan },
    checkout: { url: baseUrl + '/studio/billing/pay' }
  });
  if (!txn || !/^txn_[a-z\d]+$/.test(txn.id || '')) throw new Error('Paddle didn\'t start a checkout. Try again in a minute.');
  db.prepare('INSERT OR REPLACE INTO checkouts (transaction_id, studio_id, plan, created_at) VALUES (?, ?, ?, ?)').run(txn.id, studio.id, plan, new Date().toISOString());
  return (txn.checkout && txn.checkout.url) || (baseUrl + '/studio/billing/pay?_ptxn=' + txn.id);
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
  const item = (sub.items || []).find((i) => i.price && planOfPrice(cfg, i.price.id));
  db.prepare(`INSERT INTO subscriptions (studio_id, paddle_subscription_id, paddle_customer_id, plan, status, period_ends_at, scheduled_change, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(studio_id) DO UPDATE SET paddle_subscription_id = excluded.paddle_subscription_id,
    paddle_customer_id = excluded.paddle_customer_id, plan = excluded.plan, status = excluded.status, period_ends_at = excluded.period_ends_at,
    scheduled_change = excluded.scheduled_change, updated_at = excluded.updated_at`)
    .run(studioId, sub.id, sub.customer_id || null, item ? planOfPrice(cfg, item.price.id) : null, String(sub.status || ''),
      (sub.current_billing_period && sub.current_billing_period.ends_at) || null,
      sub.scheduled_change ? sub.scheduled_change.action + ' ' + (sub.scheduled_change.effective_at || '') : null, new Date().toISOString());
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

module.exports = { PLANS, FOUNDING_SPOTS, config, ready, status, startCheckout, verify, handle, portalUrl, planOfPrice };
