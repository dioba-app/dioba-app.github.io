'use strict';
/*
 * The public demo (dioba.app/studio/demo). Each visitor gets their own throwaway studio with a sample game, filled
 * in like a real one: six months of revenue, an amount to recoup and three people with different deals, plus sample
 * Steam sales for the same months (for the Finances page) that add up to about the typed revenue, and smaller
 * itch.io and Epic sales for those months (on top: the typed revenue stays what it is). They can
 * change anything. Nothing is emailed (statements are marked sent without leaving the server), Steam can't be
 * connected, and the studio deletes itself after DEMO_HOURS. Demos are also test accounts on the admin page.
 */
const crypto = require('node:crypto');
const studios = require('./studios');
const admin = require('./admin');
const { tx } = require('./db');

const DEMO_HOURS = 24;
const MAX_DEMOS = 500;          // live demos at once; more means someone is scripting it
const DOMAIN = 'demo.invalid';  // a reserved domain: no email can ever be delivered there

const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const isDemo = (studio) => !!(studio && studio.demo_until);
const isDemoEmail = (email) => String(email || '').toLowerCase().endsWith('@' + DOMAIN);

/** Deletes demos whose time is up. Returns how many. */
function cleanup(db, nowMs = Date.now()) {
  return Number(db.prepare('DELETE FROM studios WHERE demo_until IS NOT NULL AND demo_until < ?').run(iso(nowMs)).changes);
}

/** Makes a new demo studio and returns its id. */
function create(db, nowMs = Date.now()) {
  cleanup(db, nowMs);
  if (db.prepare('SELECT COUNT(*) AS n FROM studios WHERE demo_until IS NOT NULL').get().n >= MAX_DEMOS) {
    throw new Error('The demo is very busy right now. Please try again in a while.');
  }
  const id = studios.addStudio(db, 'Demo Studio', 'demo-' + crypto.randomBytes(6).toString('hex') + '@' + DOMAIN);
  db.prepare('UPDATE studios SET is_test = 1, demo_until = ? WHERE id = ?').run(iso(nowMs + DEMO_HOURS * 3600000), id);
  admin.sampleData(db, id, '', new Date(nowMs));
  db.prepare("UPDATE games SET name = 'Moonlit Harbor' WHERE studio_id = ?").run(id);
  // The sample people get example.com addresses, so sending statements can be tried (a demo never emails anyone)
  // (and plain names: in a demo the whole studio is a sample)
  for (const m of db.prepare('SELECT id, name FROM team_members WHERE studio_id = ?').all(id)) {
    const name = m.name.replace(/ \(sample\)$/, '');
    db.prepare('UPDATE team_members SET name = ?, email = ? WHERE id = ?').run(name, name.split(/\s/)[0].toLowerCase() + '@example.com', m.id);
  }
  sampleSales(db, id);
  sampleStoreSales(db, id);
  return id;
}

/* ---------- Sample Steam sales ---------- */

// The sample game's Steam products: [appid, packageid, name, price in USD, share of the base game's units]
const PRODUCTS = [
  { appid: '3105810', packageid: '1045210', app: 'Moonlit Harbor', name: 'Moonlit Harbor', price: 19.99, share: 1 },
  { appid: '3105820', packageid: '1045220', app: 'Moonlit Harbor - Tidewater', name: 'Moonlit Harbor - Tidewater (DLC)', price: 6.99, share: 0.22, fromMonth: 2 },
  { appid: '3105830', packageid: '1045230', app: 'Moonlit Harbor Soundtrack', name: 'Moonlit Harbor - Original Soundtrack', price: 7.99, share: 0.07 }
];
// [country, share of buyers, VAT or sales tax, regional price as a share of the US price, currency]
const COUNTRIES = [
  ['US', 0.30, 0.04, 1, 'USD'], ['DE', 0.10, 0.19, 1, 'EUR'], ['GB', 0.06, 0.2, 0.95, 'GBP'], ['FR', 0.05, 0.2, 1, 'EUR'],
  ['CN', 0.06, 0, 0.55, 'CNY'], ['CA', 0.04, 0.08, 0.85, 'CAD'], ['BR', 0.04, 0, 0.55, 'BRL'], ['PL', 0.03, 0.23, 0.75, 'PLN'],
  ['AU', 0.03, 0.1, 0.85, 'AUD'], ['JP', 0.03, 0.1, 0.85, 'JPY'], ['KR', 0.02, 0.1, 0.75, 'KRW'], ['NL', 0.02, 0.21, 1, 'EUR'],
  ['SE', 0.015, 0.25, 1, 'SEK'], ['ES', 0.02, 0.21, 1, 'EUR'], ['IT', 0.02, 0.22, 1, 'EUR'], ['TR', 0.015, 0.2, 0.45, 'USD'],
  ['UA', 0.01, 0, 0.5, 'UAH'], ['MX', 0.015, 0.16, 0.6, 'MXN'], ['CZ', 0.01, 0.21, 0.8, 'CZK'], ['HR', 0.008, 0.25, 1, 'EUR'],
  ['IN', 0.01, 0.18, 0.45, 'INR'], ['AR', 0.01, 0, 0.45, 'USD']
];
const PLATFORMS = [['Windows', 0.89], ['Linux', 0.06], ['Mac', 0.05]];   // Steam Deck counts as Linux
const REFUND_RATE = 0.06;

/** A small seeded random generator, so every demo gets the same sample. */
function random(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const SEASONS = ['Winter', 'Winter', 'Spring', 'Spring', 'Spring', 'Summer', 'Summer', 'Summer', 'Autumn', 'Autumn', 'Autumn', 'Winter'];

/**
 * Six months of Steam sales for a demo's game, in the months its typed revenue covers: a launch spike with a launch
 * discount, a DLC two months later, a seasonal sale, about 6 % refunds, press and retail key activations, ~20
 * countries and three platforms. Each month's net adds up to about what its typed revenue would be after Steam's cut.
 */
function sampleSales(db, studioId) {
  const game = db.prepare('SELECT * FROM games WHERE studio_id = ? ORDER BY id').get(studioId);
  const months = db.prepare('SELECT month, override_cents FROM revenue_months WHERE game_id = ? AND studio_id = ? ORDER BY month').all(game.id, studioId);
  if (!months.length) return 0;
  const cut = Number(game.steam_cut_pct) || 30, rate = Number(game.usd_rate) || 1;
  const rnd = random(20261201);
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  const start = Date.parse(months[0].month + '-01T00:00:00Z');
  const lastMonth = months[months.length - 1].month;
  const end = Date.UTC(+lastMonth.slice(0, 4), +lastMonth.slice(5, 7), 0);   // the last day of the last month
  const saleMonth = months[1].month;                                          // a seasonal sale in the second month
  const sale = { id: '41187', pct: 25, from: saleMonth + '-12', to: saleMonth + '-25',
    name: SEASONS[+saleMonth.slice(5, 7) - 1] + ' Sale ' + saleMonth.slice(0, 4) + ' - 25% off' };
  const launch = { id: '41001', pct: 10, from: day(start), to: day(start + 6 * 86400000), name: 'Launch discount - 10% off' };
  const dlcStart = months[2].month + '-01';
  const dlc = { id: '41213', pct: 15, from: dlcStart, to: day(Date.parse(dlcStart + 'T00:00:00Z') + 6 * 86400000), name: 'Tidewater launch - 15% off' };

  // How many units each product sells on a day, before scaling (a launch spike that settles into a long tail)
  const plan = [];
  for (let ms = start, i = 0; ms <= end; ms += 86400000, i++) {
    const date = day(ms);
    const weekend = [0, 6].includes(new Date(ms).getUTCDay()) ? 1.25 : 1;
    const base = (0.35 + 3.2 * Math.exp(-i / 6) + 0.9 * Math.exp(-i / 45)) * weekend;
    for (const p of PRODUCTS) {
      if (p.fromMonth && date < months[p.fromMonth].month) continue;
      let w = base * p.share, discount = null;
      const inSale = date >= sale.from && date <= sale.to;
      if (inSale) { w *= 3.2; discount = sale; }
      else if (p === PRODUCTS[0] && date <= launch.to) discount = launch;
      if (p === PRODUCTS[1]) {
        const d = Math.round((ms - Date.parse(dlcStart + 'T00:00:00Z')) / 86400000);
        w *= 1 + 6 * Math.exp(-d / 5);
        if (!inSale && date >= dlc.from && date <= dlc.to) discount = dlc;
      }
      plan.push({ date, month: date.slice(0, 7), p, w, discount });
    }
  }
  // Scale each month so its net (after refunds and tax, at ~80 % of the list price) is about the typed revenue
  const target = Object.fromEntries(months.map((m) => [m.month, (m.override_cents || 0) / 100 / (1 - cut / 100) / rate]));
  const avgNet = 0.8 * (1 - REFUND_RATE);
  const expected = {};
  plan.forEach((x) => { expected[x.month] = (expected[x.month] || 0) + x.w * x.p.price * (1 - (x.discount ? x.discount.pct : 0) / 100) * avgNet; });
  const pickOf = (list, i) => { let r = rnd() * list.reduce((a, x) => a + x[i], 0); for (const x of list) { r -= x[i]; if (r <= 0) return x; } return list[list.length - 1]; };
  const round = (v) => Math.floor(v) + (rnd() < v - Math.floor(v) ? 1 : 0);      // random rounding keeps the totals right

  const rows = new Map();   // date|appid|country|platform|discount -> row
  const add = (date, p, c, platform, discount, sold, returned, activated, saleType) => {
    const k = [date, p.packageid, c[0], platform, discount ? discount.id : '', saleType].join('|');
    const r = rows.get(k) || { date, p, c, platform, discount, sold: 0, returned: 0, activated: 0, saleType };
    r.sold += sold; r.returned += returned; r.activated += activated;
    rows.set(k, r);
  };
  for (const x of plan) {
    const units = round(x.w * (target[x.month] || 0) / (expected[x.month] || 1));
    for (let u = 0; u < units; u++) add(x.date, x.p, pickOf(COUNTRIES, 1), pickOf(PLATFORMS, 1)[0], x.discount, 1, rnd() < REFUND_RATE ? 1 : 0, 0, 'Steam');
  }
  // Keys: press and creators at launch, then a few retail and giveaway keys now and then
  for (let ms = start, i = 0; ms <= end; ms += 86400000, i++) {
    const keys = i < 10 ? round(6 * Math.exp(-i / 4)) : rnd() < 0.12 ? 1 + round(rnd() * 2) : 0;
    for (let k = 0; k < keys; k++) add(day(ms), PRODUCTS[0], pickOf(COUNTRIES, 1), 'Unknown', null, 0, 0, 1, 'Retail');
  }

  return tx(db, () => {
    const ins = db.prepare(`INSERT INTO sales (studio_id, date, line_item_type, appid, packageid, country, platform, currency, net_units,
      gross_usd4, returns_usd4, tax_usd4, net_usd4, gross_units, returned_units, activated_units, discount_pct, discount_id, sale_type)
      VALUES (?,?,'Package',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const r of rows.values()) {
      const unit4 = Math.round(r.p.price * r.c[3] * (1 - (r.discount ? r.discount.pct : 0) / 100) * 100) * 100;   // a whole-cent price
      const gross4 = r.sold * unit4, returns4 = -r.returned * unit4;
      const tax4 = Math.round((gross4 + returns4) * r.c[2] / (1 + r.c[2]));
      ins.run(studioId, r.date, r.p.appid, r.p.packageid, r.c[0], r.platform, r.saleType === 'Retail' ? '' : r.c[4], r.sold - r.returned,
        gross4, returns4, tax4, gross4 + returns4 - tax4, r.sold, r.returned, r.activated,
        r.discount ? r.discount.pct : 0, r.discount ? r.discount.id : '', r.saleType);
    }
    const name = db.prepare('INSERT OR REPLACE INTO steam_names (studio_id, kind, steam_id, name) VALUES (?,?,?,?)');
    PRODUCTS.forEach((p) => { name.run(studioId, 'app', p.appid, p.app); name.run(studioId, 'package', p.packageid, p.name); });
    const discount = db.prepare('INSERT OR REPLACE INTO steam_discounts (studio_id, discount_id, name) VALUES (?,?,?)');
    [launch, sale, dlc].forEach((d) => discount.run(studioId, d.id, d.name));
    return rows.size;
  });
}

/* ---------- Sample itch.io and Epic sales ---------- */

// The sample game on the other stores: smaller than Steam, as for most studios. share = of the month's Steam net.
const STORE_SAMPLE = {
  itch: { share: 0.05, refund: 0.02, products: [{ id: '2871034', name: 'Moonlit Harbor', price: 17.99, share: 1 }] },
  epic: { share: 0.12, refund: 0.04, products: [
    { id: 'b6f1c0a2e9d84c4f9a3e5d7c1b2a4f60', name: 'Moonlit Harbor', price: 19.99, share: 1 },
    { id: '4e2d9b7a1c3f4e8a9b6d2c5f7a1e3b90', name: 'Moonlit Harbor - Tidewater', price: 6.99, share: 0.25, fromMonth: 2 }] }
};
const ITCH_BEFORE = { cents: 184630, purchases: 131, downloads: 412 };   // "lifetime before connecting" (the baseline snapshot)

/**
 * itch.io and Epic sales for a demo's game in the same months as its Steam samples, as the itch.io sync and an Epic
 * import would have saved them: itch.io one USD row a day with no country (the difference between two days'
 * lifetime totals) plus a baseline snapshot the day before; Epic daily rows per product and country, in USD, as one
 * sample import. A demo can't connect a real key.
 */
function sampleStoreSales(db, studioId) {
  const game = db.prepare('SELECT * FROM games WHERE studio_id = ? ORDER BY id').get(studioId);
  const months = db.prepare('SELECT month, override_cents FROM revenue_months WHERE game_id = ? AND studio_id = ? ORDER BY month').all(game.id, studioId);
  if (!months.length) return 0;
  const cut = Number(game.steam_cut_pct) || 30, rate = Number(game.usd_rate) || 1;
  const rnd = random(20261212);
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  const start = Date.parse(months[0].month + '-01T00:00:00Z');
  const lastMonth = months[months.length - 1].month;
  const end = Date.UTC(+lastMonth.slice(0, 4), +lastMonth.slice(5, 7), 0);
  const steamNet = Object.fromEntries(months.map((m) => [m.month, (m.override_cents || 0) / 100 / (1 - cut / 100) / rate]));
  const pickOf = (list, i) => { let r = rnd() * list.reduce((a, x) => a + x[i], 0); for (const x of list) { r -= x[i]; if (r <= 0) return x; } return list[list.length - 1]; };
  const round = (v) => Math.floor(v) + (rnd() < v - Math.floor(v) ? 1 : 0);

  const out = { itch: new Map(), epic: new Map() };
  for (const store of ['itch', 'epic']) {
    const s = STORE_SAMPLE[store];
    const plan = [];
    for (let ms = start, i = 0; ms <= end; ms += 86400000, i++) {
      const date = day(ms);
      const w = (0.4 + 2.5 * Math.exp(-i / 7) + 0.8 * Math.exp(-i / 50)) * ([0, 6].includes(new Date(ms).getUTCDay()) ? 1.2 : 1);
      s.products.forEach((p) => { if (!p.fromMonth || date >= months[p.fromMonth].month) plan.push({ date, month: date.slice(0, 7), p, w: w * p.share }); });
    }
    const expected = {};
    plan.forEach((x) => { expected[x.month] = (expected[x.month] || 0) + x.w * x.p.price * (store === 'epic' ? 0.82 : 0.98); });
    for (const x of plan) {
      const n = round(x.w * steamNet[x.month] * s.share / (expected[x.month] || 1));
      for (let u = 0; u < n; u++) {
        const c = store === 'epic' ? pickOf(COUNTRIES, 1) : null;
        const k = [x.date, x.p.id, c ? c[0] : ''].join('|');
        const r = out[store].get(k) || { date: x.date, p: x.p, c, sold: 0, returned: 0 };
        r.sold++; if (rnd() < s.refund) r.returned++;
        out[store].set(k, r);
      }
    }
  }

  return tx(db, () => {
    const ins = db.prepare(`INSERT INTO store_sales (studio_id, store, date, product_id, product_name, country, platform, currency,
      gross_units, returned_units, net_units, gross4, returns4, tax4, net4, import_id) VALUES (?,?,?,?,?,?,?,'USD',?,?,?,?,?,?,?,?)`);
    // itch.io: lifetime earnings in cents (no tax shown); a day's row is the change since the day before
    let cents = 0, bought = 0;
    for (const r of [...out.itch.values()].sort((a, b) => (a.date < b.date ? -1 : 1))) {
      const unit4 = Math.round(r.p.price * 100) * 100;
      const gross4 = r.sold * unit4, returns4 = r.returned * unit4;
      ins.run(studioId, 'itch', r.date, r.p.id, r.p.name, '', '', r.sold, r.returned, r.sold - r.returned, gross4, returns4, 0, gross4 - returns4, null);
      cents += (gross4 - returns4) / 100; bought += r.sold - r.returned;
    }
    const p = STORE_SAMPLE.itch.products[0];
    const snap = db.prepare('INSERT OR REPLACE INTO itch_snapshots (studio_id, itch_game_id, taken_on, title, earnings, purchases, downloads) VALUES (?,?,?,?,?,?,?)');
    snap.run(studioId, p.id, day(start - 86400000), p.name, JSON.stringify({ USD: ITCH_BEFORE.cents }), ITCH_BEFORE.purchases, ITCH_BEFORE.downloads);
    snap.run(studioId, p.id, day(end), p.name, JSON.stringify({ USD: ITCH_BEFORE.cents + cents }), ITCH_BEFORE.purchases + bought,
      ITCH_BEFORE.downloads + Math.round(bought * 2.4));
    // Epic: one sample import, prices in USD by region, VAT or sales tax by country
    const epicRows = [...out.epic.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const imp = Number(db.prepare(`INSERT INTO store_imports (studio_id, store, file_name, imported_at, who, rows_used, first_date, last_date)
      VALUES (?, 'epic', 'epic-sales-report-sample.csv', ?, 'Dioba', ?, ?, ?)`).run(studioId, iso(Date.now()), epicRows.length, day(start), day(end)).lastInsertRowid);
    for (const r of epicRows) {
      const unit4 = Math.round(r.p.price * r.c[3] * 100) * 100;
      const gross4 = r.sold * unit4, returns4 = r.returned * unit4;
      const tax4 = Math.round((gross4 - returns4) * r.c[2] / (1 + r.c[2]));
      ins.run(studioId, 'epic', r.date, r.p.id, r.p.name, r.c[0], 'Windows', r.sold, r.returned, r.sold - r.returned, gross4, returns4, tax4, gross4 - returns4 - tax4, imp);
    }
    return out.itch.size + epicRows.length;
  });
}

/** "in 23 hours", "in 40 minutes": how long a demo has left. */
function timeLeft(studio, nowMs = Date.now()) {
  const min = Math.max(0, Math.round((Date.parse(studio.demo_until) - nowMs) / 60000));
  return min >= 90 ? 'in ' + Math.round(min / 60) + ' hours' : 'in ' + min + ' minutes';
}

module.exports = { create, cleanup, sampleSales, sampleStoreSales, isDemo, isDemoEmail, timeLeft, DEMO_HOURS, MAX_DEMOS };
