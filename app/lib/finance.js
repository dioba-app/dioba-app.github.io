'use strict';
/*
 * The Finances page's numbers: read-only sums of a studio's Steam sales (the sales table, filled by lib/sync.js).
 * Money stays in whole US dollars x 10,000 (usd4) as Steam reports it; it is only formatted at the edge.
 * Refunds (returns4, returnedUnits) are positive amounts here, whatever sign Steam used; net4 is Steam's own net
 * (gross less refunds less tax). Dates are Steam's (YYYY-MM-DD, Pacific time). Every query is scoped to one studio.
 *
 * A filter is { from, to, apps, label, game, gameName, period, store, prods }: apps is an array of Steam app IDs, or null
 * for all. store is 'steam' (Steam's sales table only: the queries from before other stores, unchanged), 'itch' or
 * 'epic' (store_sales), or 'all' (both, through one UNION ALL source with Steam's column names). A filter without a
 * store reads Steam only, as it always did. prods is a game's itch.io/Epic products (stores.gameProducts), null = all.
 * The page is in US dollars: itch.io/Epic rows in another currency are left out of every sum (skipped() lists them).
 */
const { appList } = require('./revenue');
const stores = require('./stores');

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const PERIODS = { '30d': 'Last 30 days', '90d': 'Last 90 days', '12m': 'Last 12 months', ytd: 'Year to date', all: 'All time', custom: 'Custom' };

/* ---------- dates (all in UTC, so no time zone shifts a day) ---------- */
const toMs = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const fromMs = (ms) => new Date(ms).toISOString().slice(0, 10);
const addDays = (d, n) => fromMs(toMs(d) + n * 86400000);
const daysBetween = (a, b) => Math.round((toMs(b) - toMs(a)) / 86400000);   // b - a
/** A real calendar date from 2000 to 2100, or null. */
function validDate(v) {
  const s = String(v == null ? '' : v).trim();
  const m = s.match(DATE);
  if (!m || s < '2000-01-01' || s > '2100-12-31') return null;
  return fromMs(toMs(s)) === s ? s : null;
}
/** The Monday of a date's week. */
const monday = (d) => addDays(d, -((new Date(toMs(d)).getUTCDay() + 6) % 7));
const todayUtc = () => new Date().toISOString().slice(0, 10);

/* ---------- SQL helpers ---------- */
/** WHERE clause and its values for a filter, on the sales table aliased s. */
function where(studioId, f) {
  const apps = Array.isArray(f.apps) ? f.apps.map(String) : null;
  return {
    sql: 's.studio_id = ? AND s.date >= ? AND s.date <= ?' + (apps && apps.length ? ' AND s.appid IN (' + apps.map(() => '?').join(',') + ')' : ''),
    args: [studioId, f.from, f.to].concat(apps && apps.length ? apps : [])
  };
}
const STORE_KEYS = ['all', 'steam', 'itch', 'epic'];
/** The store a filter reads; a filter without one (or with junk) reads Steam only, as before other stores existed. */
const storeOf = (f) => (f && STORE_KEYS.includes(f.store) ? f.store : 'steam');
/** Whether a filter includes Steam's rows. */
const withSteam = (f) => storeOf(f) === 'all' || storeOf(f) === 'steam';

/**
 * WHERE clause on store_sales (aliased ss) for a studio, the stores a filter reads and a game's products; no dates,
 * no currency. extra: more SQL to AND on, with its values.
 */
function otherWhere(studioId, store, prods, extra = '', extraArgs = []) {
  const list = store === 'all' ? stores.OTHER : [store];
  const scope = stores.productScope(prods, 'ss');
  return {
    sql: 'ss.studio_id = ? AND ss.store IN (' + list.map(() => '?').join(',') + ')' + extra + ' AND ' + scope.sql,
    args: [studioId, ...list, ...extraArgs, ...scope.args]
  };
}

/**
 * Where a filter's rows come from: { from, sql, args } for "SELECT ... FROM <from> WHERE <sql>", the rows aliased s.
 * For Steam it is exactly the sales table and the WHERE clause from before; otherwise a UNION ALL subquery whose
 * columns have Steam's names (store rows: amounts in USD only, no app/package, no activations or discounts).
 */
function source(studioId, f) {
  const store = storeOf(f);
  const w = where(studioId, f);
  if (store === 'steam') return { from: 'sales s', sql: w.sql, args: w.args };
  const parts = [], args = [];
  if (store === 'all') {
    parts.push(`SELECT 'steam' AS store, s.id, s.studio_id, s.date, s.line_item_type, s.appid, s.packageid, '' AS product_id, '' AS product_name,
      s.country, s.platform, s.currency, s.gross_usd4, s.returns_usd4, s.tax_usd4, s.net_usd4, s.gross_units, s.returned_units, s.net_units,
      s.activated_units, s.discount_pct, s.discount_id, s.sale_type FROM sales s WHERE ` + w.sql);
    args.push(...w.args);
  }
  const o = otherWhere(studioId, store, f.prods, " AND ss.date >= ? AND ss.date <= ? AND ss.currency = 'USD'", [f.from, f.to]);
  parts.push(`SELECT ss.store AS store, ss.id AS id, ss.studio_id AS studio_id, ss.date AS date, '' AS line_item_type, '' AS appid, '' AS packageid,
    ss.product_id AS product_id, ss.product_name AS product_name, ss.country AS country, ss.platform AS platform, ss.currency AS currency,
    ss.gross4 AS gross_usd4, ss.returns4 AS returns_usd4, ss.tax4 AS tax_usd4, ss.net4 AS net_usd4, ss.gross_units AS gross_units,
    ss.returned_units AS returned_units, ss.net_units AS net_units, 0 AS activated_units, 0 AS discount_pct, '' AS discount_id, '' AS sale_type
    FROM store_sales ss WHERE ` + o.sql);
  args.push(...o.args);
  return { from: '(' + parts.join(' UNION ALL ') + ') s', sql: '1', args };
}

const SUMS = `COALESCE(SUM(s.gross_usd4), 0) AS gross4, COALESCE(SUM(ABS(s.returns_usd4)), 0) AS returns4,
  COALESCE(SUM(s.tax_usd4), 0) AS tax4, COALESCE(SUM(s.net_usd4), 0) AS net4, COALESCE(SUM(s.gross_units), 0) AS grossUnits,
  COALESCE(SUM(ABS(s.returned_units)), 0) AS returnedUnits, COALESCE(SUM(s.net_units), 0) AS netUnits,
  COALESCE(SUM(s.activated_units), 0) AS activatedUnits`;
const NUMS = ['gross4', 'returns4', 'tax4', 'net4', 'grossUnits', 'returnedUnits', 'netUnits', 'activatedUnits'];
const nums = (r) => { const o = {}; NUMS.forEach((k) => { o[k] = Number((r && r[k]) || 0); }); return o; };
const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));
/** Whether a breakdown row has any money or units sold (rows with only key activations have neither). */
const any = (r) => !!(r.gross4 || r.returns4 || r.net4 || r.grossUnits || r.returnedUnits || r.netUnits);

/* ---------- range and filters ---------- */

/**
 * The first and last date with sales, or nulls. apps (optional) limits Steam to some apps; scope (optional)
 * { store, prods } picks the stores (default Steam only) and a game's itch.io/Epic products. Every currency counts
 * here, so a period still reaches the days whose sales the page has to leave out (and says so).
 */
function range(db, studioId, apps = null, scope = null) {
  const store = storeOf(scope);
  let first = null, last = null;
  const take = (r) => {
    if (r && r.first && (!first || r.first < first)) first = r.first;
    if (r && r.last && (!last || r.last > last)) last = r.last;
  };
  if (store === 'steam' || store === 'all') {
    const a = Array.isArray(apps) && apps.length ? apps.map(String) : [];
    take(db.prepare('SELECT MIN(date) AS first, MAX(date) AS last FROM sales WHERE studio_id = ?' +
      (a.length ? ' AND appid IN (' + a.map(() => '?').join(',') + ')' : '')).get(studioId, ...a));
  }
  if (store !== 'steam') {
    const o = otherWhere(studioId, store, scope.prods);
    take(db.prepare('SELECT MIN(ss.date) AS first, MAX(ss.date) AS last FROM store_sales ss WHERE ' + o.sql).get(...o.args));
  }
  return { first, last };
}

/**
 * A filter from the page's query: game = a game id or 'all'; period = 30d | 90d | 12m | ytd | all | custom (with
 * from/to as YYYY-MM-DD); store = all | steam | itch | epic. Periods end at the last date with data, not today. Bad
 * input never throws: an unknown game means all games, an unknown period (or a custom one without a usable date)
 * means the last 90 days, a missing or unknown store means defaultStore (the page passes 'all'; Steam otherwise, so
 * callers from before other stores get Steam's numbers).
 */
function filterFor(db, studioId, q = {}, defaultStore = 'steam') {
  q = q || {};
  let game = null;
  const gid = String(q.game == null ? '' : q.game).trim();
  if (/^\d{1,10}$/.test(gid)) game = db.prepare('SELECT id, studio_id, name, apps FROM games WHERE studio_id = ? AND id = ?').get(studioId, Number(gid)) || null;
  const store = typeof q.store === 'string' && STORE_KEYS.includes(q.store) ? q.store : STORE_KEYS.includes(defaultStore) ? defaultStore : 'steam';
  const prods = game && store !== 'steam' ? stores.gameProducts(db, game) : null;
  const appIds = game ? appList(game.apps) : [];
  const apps = appIds.length ? appIds : null;
  const own = range(db, studioId, apps, { store, prods });
  const all = own.last ? own : range(db, studioId, null, { store });
  const last = all.last || todayUtc();
  const first = all.first || last;

  let period = typeof q.period === 'string' && Object.prototype.hasOwnProperty.call(PERIODS, q.period) ? q.period : '90d';
  let from, to = last;
  if (period === 'custom') {
    let a = validDate(q.from), b = validDate(q.to);
    if (!a && !b) period = '90d';
    else {
      a = a || first; b = b || last;
      if (a > b) [a, b] = [b, a];
      from = a; to = b;
    }
  }
  if (period === '30d') from = addDays(last, -29);
  else if (period === '90d') from = addDays(last, -89);
  else if (period === '12m') {
    const y = String(+last.slice(0, 4) - 1);
    from = addDays(validDate(y + last.slice(4)) || y + '-02-28', 1);   // the day after the same date a year earlier
  } else if (period === 'ytd') from = last.slice(0, 4) + '-01-01';
  else if (period === 'all') from = first <= last ? first : last;
  const name = period === 'ytd' ? 'Year to date ' + last.slice(0, 4) : period === 'custom' ? 'From ' + from + ' to ' + to : PERIODS[period];
  return {
    from, to, apps, label: period === 'custom' ? name : name + ' (' + from + ' to ' + to + ')',
    game: game ? game.id : 'all', gameName: game ? game.name : 'All games', period, store, prods
  };
}

/** The period of the same length just before a filter's (same game). */
function previous(f) {
  const days = daysBetween(f.from, f.to) + 1;
  const to = addDays(f.from, -1), from = addDays(to, -(days - 1));
  return Object.assign({}, f, { from, to, period: 'previous', label: 'Previous ' + days + ' day' + (days === 1 ? '' : 's') + ' (' + from + ' to ' + to + ')' });
}

/** Days in a filter's period, first and last included. */
const days = (f) => daysBetween(f.from, f.to) + 1;

/* ---------- sums ---------- */

/**
 * Totals for a filter: { gross4, returns4, tax4, net4, grossUnits, returnedUnits, netUnits, activatedUnits,
 * refundRate (returns4 / gross4, null without sales), discounted4 (gross sold at a discount), days (in the period) }.
 */
function totals(db, studioId, f) {
  const w = source(studioId, f);
  const r = db.prepare('SELECT ' + SUMS + ', COALESCE(SUM(CASE WHEN s.discount_pct > 0 THEN s.gross_usd4 ELSE 0 END), 0) AS discounted4 FROM ' + w.from + ' WHERE ' + w.sql).get(...w.args);
  const t = nums(r);
  t.refundRate = t.gross4 > 0 ? t.returns4 / t.gross4 : null;
  t.discounted4 = Number((r && r.discounted4) || 0);
  t.days = days(f);
  return t;
}

/** day, week (≤ 26 weeks) or month, so a chart has a sensible number of points. */
function autoStep(f) {
  const n = days(f);
  return n <= 62 ? 'day' : n <= 26 * 7 ? 'week' : 'month';
}

/** The period a date falls in: the date, its week's Monday, or YYYY-MM. */
const periodOf = (d, step) => step === 'month' ? d.slice(0, 7) : step === 'week' ? monday(d) : d;

/**
 * Sums per day, week (starting Monday; period = that Monday) or month (period = YYYY-MM), with every period in the
 * filter present (zeros where nothing sold): [{ period, gross4, returns4, tax4, net4, grossUnits, returnedUnits, netUnits }].
 */
function series(db, studioId, f, step) {
  step = step === 'week' || step === 'month' ? step : step === 'day' ? 'day' : autoStep(f);
  const keys = ['gross4', 'returns4', 'tax4', 'net4', 'grossUnits', 'returnedUnits', 'netUnits'];
  const out = new Map();
  const zero = (period) => Object.assign({ period }, Object.fromEntries(keys.map((k) => [k, 0])));
  if (step === 'month') {
    let y = +f.from.slice(0, 4), m = +f.from.slice(5, 7);
    const end = f.to.slice(0, 7);
    for (let p = f.from.slice(0, 7); p <= end && out.size < 2400; ) {
      out.set(p, zero(p));
      if (++m > 12) { m = 1; y++; }
      p = y + '-' + String(m).padStart(2, '0');
    }
  } else {
    const inc = step === 'week' ? 7 : 1;
    for (let d = periodOf(f.from, step); d <= f.to && out.size < 40000; d = addDays(d, inc)) out.set(d, zero(d));
  }
  const w = source(studioId, f);
  for (const r of db.prepare('SELECT s.date, ' + SUMS + ' FROM ' + w.from + ' WHERE ' + w.sql + ' GROUP BY s.date').all(...w.args)) {
    const p = out.get(periodOf(r.date, step));
    if (!p) continue;
    const v = nums(r);
    keys.forEach((k) => { p[k] += v[k]; });
  }
  return Array.from(out.values());
}

/* ---------- breakdowns ---------- */

/** By country, best net first; past `limit` countries the rest are one "Other countries" row. Countries with no sales are left out. */
function byCountry(db, studioId, f, limit = 15) {
  const w = source(studioId, f);
  const keys = ['gross4', 'returns4', 'net4', 'grossUnits', 'returnedUnits', 'netUnits'];
  const list = db.prepare('SELECT s.country, ' + SUMS + ' FROM ' + w.from + ' WHERE ' + w.sql + ' GROUP BY s.country ORDER BY net4 DESC, s.country').all(...w.args)
    .map((r) => Object.assign({ country: r.country, name: countryName(r.country) }, pick(nums(r), keys))).filter(any);
  limit = Math.max(1, Math.floor(Number(limit) || 15));
  if (list.length <= limit) return list;
  const other = { country: 'other', name: 'Other countries' };
  keys.forEach((k) => { other[k] = list.slice(limit).reduce((a, r) => a + r[k], 0); });
  return list.slice(0, limit).concat([other]);
}

/** Steam's platform text -> [key, label] */
function platformOf(p) {
  const s = String(p || '').toLowerCase();
  if (/win/.test(s)) return ['windows', 'Windows'];
  if (/mac|osx|os x/.test(s)) return ['macos', 'macOS'];
  if (/linux|steamos|steam deck/.test(s)) return ['linux', 'Linux'];
  return ['other', 'Other/unknown'];
}

/** By platform (Windows, macOS, Linux, Other/unknown), best net first. Platforms with no sales are left out. */
function byPlatform(db, studioId, f) {
  const w = source(studioId, f);
  const out = new Map();
  for (const r of db.prepare('SELECT s.platform, ' + SUMS + ' FROM ' + w.from + ' WHERE ' + w.sql + ' GROUP BY s.platform').all(...w.args)) {
    const [platform, label] = platformOf(r.platform);
    const o = out.get(platform) || { platform, label, gross4: 0, returns4: 0, net4: 0, netUnits: 0, grossUnits: 0, returnedUnits: 0 };
    const v = nums(r);
    ['gross4', 'returns4', 'net4', 'netUnits', 'grossUnits', 'returnedUnits'].forEach((k) => { o[k] += v[k]; });
    out.set(platform, o);
  }
  return Array.from(out.values()).filter(any).sort((a, b) => b.net4 - a.net4 || a.label.localeCompare(b.label));
}

/**
 * By product (each app, package and line item type: base game, DLC, soundtrack, in-game items), best net first.
 * With other stores (store not 'steam') each row also has store and productId; an itch.io/Epic product's name is the
 * store's, prefixed by the store's label when the filter reads every store ("itch.io · Moth Game").
 */
function byProduct(db, studioId, f) {
  if (storeOf(f) !== 'steam') return byProductStores(db, studioId, f);
  const w = where(studioId, f);
  return db.prepare(`SELECT s.appid, s.packageid, s.line_item_type, MAX(pn.name) AS package_name, MAX(an.name) AS app_name, ${SUMS}
    FROM sales s
    LEFT JOIN steam_names pn ON pn.studio_id = s.studio_id AND pn.kind = 'package' AND pn.steam_id = s.packageid
    LEFT JOIN steam_names an ON an.studio_id = s.studio_id AND an.kind = 'app' AND an.steam_id = s.appid
    WHERE ${w.sql} GROUP BY s.appid, s.packageid, s.line_item_type ORDER BY net4 DESC, s.appid, s.packageid`).all(...w.args)
    .map((r) => Object.assign({
      appid: r.appid, packageid: r.packageid, lineItemType: r.line_item_type,
      name: r.package_name || r.app_name || (r.packageid ? 'Package ' + r.packageid : r.appid ? 'App ' + r.appid : 'Unknown')
    }, pick(nums(r), ['gross4', 'returns4', 'net4', 'grossUnits', 'returnedUnits', 'netUnits', 'activatedUnits'])));
}

function byProductStores(db, studioId, f) {
  const w = source(studioId, f);
  const all = storeOf(f) === 'all';
  return db.prepare(`SELECT s.store, s.appid, s.packageid, s.line_item_type, s.product_id, MAX(s.product_name) AS product_name,
    MAX(pn.name) AS package_name, MAX(an.name) AS app_name, ${SUMS}
    FROM ${w.from}
    LEFT JOIN steam_names pn ON s.store = 'steam' AND pn.studio_id = s.studio_id AND pn.kind = 'package' AND pn.steam_id = s.packageid
    LEFT JOIN steam_names an ON s.store = 'steam' AND an.studio_id = s.studio_id AND an.kind = 'app' AND an.steam_id = s.appid
    WHERE ${w.sql} GROUP BY s.store, s.appid, s.packageid, s.line_item_type, s.product_id
    ORDER BY net4 DESC, s.appid, s.packageid, s.store, s.product_id`).all(...w.args)
    .map((r) => Object.assign(r.store === 'steam' ? {
      store: 'steam', appid: r.appid, packageid: r.packageid, lineItemType: r.line_item_type, productId: '',
      name: r.package_name || r.app_name || (r.packageid ? 'Package ' + r.packageid : r.appid ? 'App ' + r.appid : 'Unknown')
    } : {
      store: r.store, appid: '', packageid: '', lineItemType: '', productId: r.product_id,
      name: (all ? stores.label(r.store) + ' · ' : '') + (r.product_name || r.product_id)
    }, pick(nums(r), ['gross4', 'returns4', 'net4', 'grossUnits', 'returnedUnits', 'netUnits', 'activatedUnits'])));
}

/** By store, in a fixed order (Steam, itch.io, Epic), stores without sales left out: [{ store, label, gross4, returns4, tax4, net4, ...units }]. */
function byStore(db, studioId, f) {
  const w = source(studioId, f);
  const sql = storeOf(f) === 'steam' ? "SELECT 'steam' AS store, " + SUMS + ' FROM sales s WHERE ' + w.sql
    : 'SELECT s.store, ' + SUMS + ' FROM ' + w.from + ' WHERE ' + w.sql + ' GROUP BY s.store';
  const order = ['steam'].concat(stores.OTHER);
  return db.prepare(sql).all(...w.args).map((r) => Object.assign({ store: r.store, label: stores.label(r.store) }, nums(r)))
    .filter(any).sort((a, b) => order.indexOf(a.store) - order.indexOf(b.store));
}

/**
 * itch.io/Epic sales in the filter that the page leaves out because they aren't in US dollars:
 * [{ store, label, currency, rows, gross4, net4 }] (amounts in that currency x 10,000). Always [] for Steam.
 */
function skipped(db, studioId, f) {
  const store = storeOf(f);
  if (store === 'steam') return [];
  const o = otherWhere(studioId, store, f.prods, " AND ss.date >= ? AND ss.date <= ? AND ss.currency != 'USD'", [f.from, f.to]);
  return db.prepare(`SELECT ss.store, ss.currency, COUNT(*) AS n, COALESCE(SUM(ss.gross4), 0) AS gross4, COALESCE(SUM(ss.net4), 0) AS net4
    FROM store_sales ss WHERE ${o.sql} GROUP BY ss.store, ss.currency ORDER BY ss.store DESC, ss.currency`).all(...o.args)
    .map((r) => ({ store: r.store, label: stores.label(r.store), currency: r.currency, rows: Number(r.n), gross4: Number(r.gross4), net4: Number(r.net4) }));
}

/** By discount percentage (0 = full price), lowest first: [{ discountPct, gross4, net4, grossUnits }]. Steam only (other stores report no discounts). */
function byDiscount(db, studioId, f) {
  if (!withSteam(f)) return [];
  const w = where(studioId, f);
  return db.prepare('SELECT s.discount_pct, ' + SUMS + ' FROM sales s WHERE ' + w.sql + ' GROUP BY s.discount_pct ORDER BY s.discount_pct').all(...w.args)
    .map((r) => Object.assign({ discountPct: Number(r.discount_pct) }, pick(nums(r), ['gross4', 'net4', 'grossUnits', 'returns4', 'netUnits'])));
}

/** Sales made under a Steam discount (a sale event), latest first: [{ discountId, name, gross4, net4, grossUnits, first, last }]. Steam only. */
function saleEvents(db, studioId, f) {
  if (!withSteam(f)) return [];
  const w = where(studioId, f);
  return db.prepare(`SELECT s.discount_id, MAX(d.name) AS name, MIN(s.date) AS first, MAX(s.date) AS last, MAX(s.discount_pct) AS pct, ${SUMS}
    FROM sales s LEFT JOIN steam_discounts d ON d.studio_id = s.studio_id AND d.discount_id = s.discount_id
    WHERE ${w.sql} AND s.discount_id != '' GROUP BY s.discount_id ORDER BY first DESC, s.discount_id`).all(...w.args)
    .map((r) => Object.assign({ discountId: r.discount_id, name: r.name || 'Discount ' + r.discount_id }, pick(nums(r), ['gross4', 'net4', 'grossUnits', 'returns4', 'netUnits']),
      { first: r.first, last: r.last, discountPct: Number(r.pct || 0) }));
}

/** usd4 -> "12.35" (exact: rounds half away from zero on the integer). */
function usd(v4) {
  const n = Number(v4) || 0;
  const c = Math.round(Math.abs(n) / 100);
  return (n < 0 && c ? '-' : '') + Math.floor(c / 100) + '.' + String(c % 100).padStart(2, '0');
}

/**
 * Every stored row in the filter, for the CSV download. USD as text with 2 decimals, signs as Steam sent them. With
 * other stores (store not 'steam') each row also has store, product_id and product_name (itch.io/Epic rows: no app or
 * package; refunds negative, like Steam's; only rows in US dollars).
 */
function rows(db, studioId, f) {
  if (storeOf(f) !== 'steam') return rowsStores(db, studioId, f);
  const w = where(studioId, f);
  return db.prepare(`SELECT s.*, an.name AS app_name, pn.name AS package_name FROM sales s
    LEFT JOIN steam_names pn ON pn.studio_id = s.studio_id AND pn.kind = 'package' AND pn.steam_id = s.packageid
    LEFT JOIN steam_names an ON an.studio_id = s.studio_id AND an.kind = 'app' AND an.steam_id = s.appid
    WHERE ${w.sql} ORDER BY s.date, s.appid, s.packageid, s.country, s.platform, s.id`).all(...w.args)
    .map((r) => ({
      date: r.date, appid: r.appid, app_name: r.app_name || '', packageid: r.packageid, package_name: r.package_name || '',
      line_item_type: r.line_item_type, country: r.country, platform: r.platform, currency: r.currency,
      gross_units: Number(r.gross_units), returned_units: Number(r.returned_units), net_units: Number(r.net_units),
      activated_units: Number(r.activated_units), discount_pct: Number(r.discount_pct),
      gross_usd: usd(r.gross_usd4), returns_usd: usd(r.returns_usd4), tax_usd: usd(r.tax_usd4), net_usd: usd(r.net_usd4)
    }));
}

function rowsStores(db, studioId, f) {
  const w = source(studioId, f);
  return db.prepare(`SELECT s.*, an.name AS app_name, pn.name AS package_name FROM ${w.from}
    LEFT JOIN steam_names pn ON s.store = 'steam' AND pn.studio_id = s.studio_id AND pn.kind = 'package' AND pn.steam_id = s.packageid
    LEFT JOIN steam_names an ON s.store = 'steam' AND an.studio_id = s.studio_id AND an.kind = 'app' AND an.steam_id = s.appid
    WHERE ${w.sql} ORDER BY s.date, s.store DESC, s.appid, s.packageid, s.product_id, s.country, s.platform, s.id`).all(...w.args)
    .map((r) => {
      const steamRow = r.store === 'steam';
      return {
        date: r.date, store: r.store, appid: r.appid, app_name: r.app_name || '', packageid: r.packageid, package_name: r.package_name || '',
        product_id: steamRow ? '' : r.product_id, product_name: steamRow ? '' : r.product_name || '',
        line_item_type: r.line_item_type, country: r.country, platform: r.platform, currency: r.currency,
        gross_units: Number(r.gross_units), returned_units: Number(r.returned_units), net_units: Number(r.net_units),
        activated_units: Number(r.activated_units), discount_pct: Number(r.discount_pct),
        gross_usd: usd(r.gross_usd4), returns_usd: usd(steamRow ? r.returns_usd4 : -Math.abs(Number(r.returns_usd4))), tax_usd: usd(r.tax_usd4), net_usd: usd(r.net_usd4)
      };
    });
}

/* ---------- payout and status ---------- */

/**
 * Estimated payout from totals and a game's settings (revenue.settings(db, game)): Steam's cut of net sales
 * (steam_cut_pct, default 30) and what is left, in USD (usd4) and in the studio's currency (whole cents, at usd_rate).
 * parts (optional, byStore()'s list): each store's net less that store's cut (Steam's as above, itch.io's and Epic's
 * from stores.cutOf), summed; the result then also has cut4 (every store's cut) and cuts (per store).
 */
function payout(t, s = {}, parts = null) {
  s = s || {};
  const cut = Number(s.steam_cut_pct);
  const rate = Number(s.usd_rate);
  const cutPct = Number.isFinite(cut) && cut >= 0 && cut <= 100 && s.steam_cut_pct !== null && s.steam_cut_pct !== '' ? cut : 30;
  const usdRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
  const net4 = Number((t && t.net4) || 0);
  const steamCut4 = Math.round(net4 * cutPct / 100);
  const payoutUsd4 = net4 - steamCut4;
  if (!Array.isArray(parts)) return { steamCut4, payoutUsd4, payout: Math.round(payoutUsd4 * usdRate / 100), cutPct, usdRate, currency: s.currency || null };
  const cuts = parts.map((p) => {
    const pct = p.store === 'steam' ? cutPct : stores.cutOf(s, p.store);
    const n4 = Number(p.net4) || 0;
    const c4 = Math.round(n4 * pct / 100);
    return { store: p.store, label: stores.label(p.store), net4: n4, cutPct: pct, cut4: c4, payoutUsd4: n4 - c4 };
  });
  const steam = cuts.find((c) => c.store === 'steam');
  const cut4 = cuts.reduce((a, c) => a + c.cut4, 0);
  const pay4 = cuts.reduce((a, c) => a + c.payoutUsd4, 0);
  return { steamCut4: steam ? steam.cut4 : 0, cut4, payoutUsd4: pay4, payout: Math.round(pay4 * usdRate / 100), cutPct, usdRate, currency: s.currency || null, cuts };
}

/**
 * The studio's Steam status: connected (has a key), lastOk (last good sync), refilling (Steam's whole history is
 * being downloaded again: queued or running, while older rows exist), hasData (any Steam sales rows; demos have
 * sample rows without a key). opts.stores adds stores ({ steam, itch, epic }: connected, hasData; itch.io also lastOk),
 * withData (the stores with any sales, in order) and anyData.
 */
function info(db, studioId, opts = {}) {
  const key = db.prepare('SELECT 1 AS k FROM steam_keys WHERE studio_id = ?').get(studioId);
  const st = db.prepare('SELECT highwatermark, pending_highwatermark, last_ok_at FROM sync_state WHERE studio_id = ?').get(studioId);
  const hasData = !!db.prepare('SELECT 1 AS k FROM sales WHERE studio_id = ? LIMIT 1').get(studioId);
  const out = {
    connected: !!key,
    lastOk: (st && st.last_ok_at) || null,
    refilling: !!(key && hasData && st && String(st.highwatermark) === '0'),
    hasData
  };
  if (!opts || !opts.stores) return out;
  const itchKey = stores.keyInfo(db, studioId, 'itch');
  out.stores = {
    steam: { connected: out.connected, hasData },
    itch: { connected: !!itchKey, hasData: stores.hasData(db, studioId, 'itch'), lastOk: (itchKey && itchKey.last_ok_at) || null },
    epic: { connected: false, hasData: stores.hasData(db, studioId, 'epic') }   // no Epic API: its sales are imported reports
  };
  out.withData = ['steam'].concat(stores.OTHER).filter((k) => out.stores[k].hasData);
  out.anyData = out.withData.length > 0;
  return out;
}

/* ---------- country names (ISO 3166-1 alpha-2) ---------- */
const COUNTRIES = Object.fromEntries(('AD Andorra|AE United Arab Emirates|AF Afghanistan|AG Antigua and Barbuda|AL Albania|AM Armenia|AO Angola|' +
  'AR Argentina|AT Austria|AU Australia|AZ Azerbaijan|BA Bosnia and Herzegovina|BB Barbados|BD Bangladesh|BE Belgium|BF Burkina Faso|' +
  'BG Bulgaria|BH Bahrain|BJ Benin|BN Brunei|BO Bolivia|BR Brazil|BS Bahamas|BT Bhutan|BW Botswana|BY Belarus|BZ Belize|CA Canada|' +
  'CD DR Congo|CH Switzerland|CI Côte d\'Ivoire|CL Chile|CM Cameroon|CN China|CO Colombia|CR Costa Rica|CU Cuba|CV Cape Verde|CY Cyprus|' +
  'CZ Czechia|DE Germany|DK Denmark|DO Dominican Republic|DZ Algeria|EC Ecuador|EE Estonia|EG Egypt|ES Spain|ET Ethiopia|FI Finland|' +
  'FJ Fiji|FO Faroe Islands|FR France|GA Gabon|GB United Kingdom|GE Georgia|GH Ghana|GI Gibraltar|GL Greenland|GR Greece|GT Guatemala|' +
  'GU Guam|GY Guyana|HK Hong Kong|HN Honduras|HR Croatia|HT Haiti|HU Hungary|ID Indonesia|IE Ireland|IL Israel|IM Isle of Man|' +
  'IN India|IQ Iraq|IR Iran|IS Iceland|IT Italy|JE Jersey|JM Jamaica|JO Jordan|JP Japan|KE Kenya|KG Kyrgyzstan|KH Cambodia|' +
  'KR South Korea|KW Kuwait|KZ Kazakhstan|LA Laos|LB Lebanon|LI Liechtenstein|LK Sri Lanka|LT Lithuania|LU Luxembourg|LV Latvia|' +
  'LY Libya|MA Morocco|MC Monaco|MD Moldova|ME Montenegro|MG Madagascar|MK North Macedonia|ML Mali|MM Myanmar|MN Mongolia|MO Macau|' +
  'MT Malta|MU Mauritius|MV Maldives|MX Mexico|MY Malaysia|MZ Mozambique|NA Namibia|NE Niger|NG Nigeria|NI Nicaragua|NL Netherlands|' +
  'NO Norway|NP Nepal|NZ New Zealand|OM Oman|PA Panama|PE Peru|PG Papua New Guinea|PH Philippines|PK Pakistan|PL Poland|PR Puerto Rico|' +
  'PS Palestine|PT Portugal|PY Paraguay|QA Qatar|RE Réunion|RO Romania|RS Serbia|RU Russia|RW Rwanda|SA Saudi Arabia|SE Sweden|' +
  'SG Singapore|SI Slovenia|SK Slovakia|SM San Marino|SN Senegal|SV El Salvador|SY Syria|TH Thailand|TJ Tajikistan|TM Turkmenistan|' +
  'TN Tunisia|TR Türkiye|TT Trinidad and Tobago|TW Taiwan|TZ Tanzania|UA Ukraine|UG Uganda|US United States|UY Uruguay|UZ Uzbekistan|' +
  'VE Venezuela|VN Vietnam|XK Kosovo|YE Yemen|ZA South Africa|ZM Zambia|ZW Zimbabwe').split('|').map((x) => [x.slice(0, 2), x.slice(3)]));

/** "DE" -> "Germany"; an unknown code is shown as it is, an empty one as "Unknown". */
function countryName(code) {
  const c = String(code || '').trim().toUpperCase();
  return c ? COUNTRIES[c] || c : 'Unknown';
}

module.exports = {
  range, filterFor, previous, totals, series, autoStep, byCountry, byPlatform, byProduct, byStore, byDiscount, saleEvents, rows, skipped, payout, info,
  countryName, platformOf, usd, validDate, PERIODS, STORE_KEYS
};
