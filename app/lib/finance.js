'use strict';
/*
 * The Finances page's numbers: read-only sums of a studio's Steam sales (the sales table, filled by lib/sync.js).
 * Money stays in whole US dollars x 10,000 (usd4) as Steam reports it; it is only formatted at the edge.
 * Refunds (returns4, returnedUnits) are positive amounts here, whatever sign Steam used; net4 is Steam's own net
 * (gross less refunds less tax). Dates are Steam's (YYYY-MM-DD, Pacific time). Every query is scoped to one studio.
 *
 * A filter is { from, to, apps, label, game, gameName, period }: apps is an array of Steam app IDs, or null for all.
 */
const { appList } = require('./revenue');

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

/** The first and last date with Steam sales, or nulls. apps (optional) limits it to some Steam apps. */
function range(db, studioId, apps = null) {
  const a = Array.isArray(apps) && apps.length ? apps.map(String) : [];
  const r = db.prepare('SELECT MIN(date) AS first, MAX(date) AS last FROM sales WHERE studio_id = ?' +
    (a.length ? ' AND appid IN (' + a.map(() => '?').join(',') + ')' : '')).get(studioId, ...a);
  return { first: (r && r.first) || null, last: (r && r.last) || null };
}

/**
 * A filter from the page's query: game = a game id or 'all'; period = 30d | 90d | 12m | ytd | all | custom (with
 * from/to as YYYY-MM-DD). Periods end at the last date with data, not today. Bad input never throws: an unknown game
 * means all games, an unknown period (or a custom one without a usable date) means the last 90 days.
 */
function filterFor(db, studioId, q = {}) {
  q = q || {};
  let game = null;
  const gid = String(q.game == null ? '' : q.game).trim();
  if (/^\d{1,10}$/.test(gid)) game = db.prepare('SELECT id, name, apps FROM games WHERE studio_id = ? AND id = ?').get(studioId, Number(gid)) || null;
  const appIds = game ? appList(game.apps) : [];
  const apps = appIds.length ? appIds : null;
  const own = range(db, studioId, apps);
  const all = own.last ? own : range(db, studioId);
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
    game: game ? game.id : 'all', gameName: game ? game.name : 'All games', period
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
  const w = where(studioId, f);
  const r = db.prepare('SELECT ' + SUMS + ', COALESCE(SUM(CASE WHEN s.discount_pct > 0 THEN s.gross_usd4 ELSE 0 END), 0) AS discounted4 FROM sales s WHERE ' + w.sql).get(...w.args);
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
  const w = where(studioId, f);
  for (const r of db.prepare('SELECT s.date, ' + SUMS + ' FROM sales s WHERE ' + w.sql + ' GROUP BY s.date').all(...w.args)) {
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
  const w = where(studioId, f);
  const keys = ['gross4', 'returns4', 'net4', 'grossUnits', 'returnedUnits', 'netUnits'];
  const list = db.prepare('SELECT s.country, ' + SUMS + ' FROM sales s WHERE ' + w.sql + ' GROUP BY s.country ORDER BY net4 DESC, s.country').all(...w.args)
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
  const w = where(studioId, f);
  const out = new Map();
  for (const r of db.prepare('SELECT s.platform, ' + SUMS + ' FROM sales s WHERE ' + w.sql + ' GROUP BY s.platform').all(...w.args)) {
    const [platform, label] = platformOf(r.platform);
    const o = out.get(platform) || { platform, label, gross4: 0, returns4: 0, net4: 0, netUnits: 0, grossUnits: 0, returnedUnits: 0 };
    const v = nums(r);
    ['gross4', 'returns4', 'net4', 'netUnits', 'grossUnits', 'returnedUnits'].forEach((k) => { o[k] += v[k]; });
    out.set(platform, o);
  }
  return Array.from(out.values()).filter(any).sort((a, b) => b.net4 - a.net4 || a.label.localeCompare(b.label));
}

/** By product (each app, package and line item type: base game, DLC, soundtrack, in-game items), best net first. */
function byProduct(db, studioId, f) {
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

/** By discount percentage (0 = full price), lowest first: [{ discountPct, gross4, net4, grossUnits }]. */
function byDiscount(db, studioId, f) {
  const w = where(studioId, f);
  return db.prepare('SELECT s.discount_pct, ' + SUMS + ' FROM sales s WHERE ' + w.sql + ' GROUP BY s.discount_pct ORDER BY s.discount_pct').all(...w.args)
    .map((r) => Object.assign({ discountPct: Number(r.discount_pct) }, pick(nums(r), ['gross4', 'net4', 'grossUnits', 'returns4', 'netUnits'])));
}

/** Sales made under a Steam discount (a sale event), latest first: [{ discountId, name, gross4, net4, grossUnits, first, last }]. */
function saleEvents(db, studioId, f) {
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

/** Every stored row in the filter, for the CSV download. USD as text with 2 decimals, signs as Steam sent them. */
function rows(db, studioId, f) {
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

/* ---------- payout and status ---------- */

/**
 * Estimated payout from totals and a game's settings (revenue.settings(db, game)): Steam's cut of net sales
 * (steam_cut_pct, default 30) and what is left, in USD (usd4) and in the studio's currency (whole cents, at usd_rate).
 */
function payout(t, s = {}) {
  s = s || {};
  const cut = Number(s.steam_cut_pct);
  const rate = Number(s.usd_rate);
  const cutPct = Number.isFinite(cut) && cut >= 0 && cut <= 100 && s.steam_cut_pct !== null && s.steam_cut_pct !== '' ? cut : 30;
  const usdRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
  const net4 = Number((t && t.net4) || 0);
  const steamCut4 = Math.round(net4 * cutPct / 100);
  const payoutUsd4 = net4 - steamCut4;
  return { steamCut4, payoutUsd4, payout: Math.round(payoutUsd4 * usdRate / 100), cutPct, usdRate, currency: s.currency || null };
}

/**
 * The studio's Steam status: connected (has a key), lastOk (last good sync), refilling (Steam's whole history is
 * being downloaded again: queued or running, while older rows exist), hasData (any Steam sales rows; demos have
 * sample rows without a key).
 */
function info(db, studioId) {
  const key = db.prepare('SELECT 1 AS k FROM steam_keys WHERE studio_id = ?').get(studioId);
  const st = db.prepare('SELECT highwatermark, pending_highwatermark, last_ok_at FROM sync_state WHERE studio_id = ?').get(studioId);
  const hasData = !!db.prepare('SELECT 1 AS k FROM sales WHERE studio_id = ? LIMIT 1').get(studioId);
  return {
    connected: !!key,
    lastOk: (st && st.last_ok_at) || null,
    refilling: !!(key && hasData && st && String(st.highwatermark) === '0'),
    hasData
  };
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
  range, filterFor, previous, totals, series, autoStep, byCountry, byPlatform, byProduct, byDiscount, saleEvents, rows, payout, info,
  countryName, platformOf, usd, validDate, PERIODS
};
