'use strict';
/*
 * Steam's partner financial API (IPartnerFinancialsService), as documented at
 * https://partner.steamgames.com/doc/webapi/IPartnerFinancialsService
 *
 * fetchJson(url) is passed in, so tests can use a fake Steam. The key is part of the URL Steam
 * expects, so URLs are never logged and errors never include them.
 */

const HOST = 'https://partner.steam-api.com/IPartnerFinancialsService/';

function changedDatesUrl(key, highwatermark) {
  return HOST + 'GetChangedDatesForPartner/v001/?key=' + encodeURIComponent(key) +
    '&highwatermark=' + encodeURIComponent(String(highwatermark || '0'));
}

function detailedSalesUrl(key, date, highwatermarkId) {
  return HOST + 'GetDetailedSales/v001/?key=' + encodeURIComponent(key) +
    '&date=' + encodeURIComponent(date) + '&highwatermark_id=' + encodeURIComponent(String(highwatermarkId || '0'));
}

const unwrap = (json) => (json && json.response) ? json.response : (json || {});

/** Dates with new or recalculated sales since the highwatermark. */
async function changedDates(fetchJson, key, highwatermark) {
  const r = unwrap(await fetchJson(changedDatesUrl(key, highwatermark)));
  return {
    dates: Array.isArray(r.dates) ? r.dates.slice() : [],
    highwatermark: String(r.result_highwatermark != null ? r.result_highwatermark : (highwatermark || '0'))
  };
}

/**
 * Every sales record for one date. Paging: start at highwatermark_id 0, send back max_id,
 * stop when max_id equals what was sent (Steam's documented rule).
 */
async function salesForDate(fetchJson, key, date) {
  let sent = '0', pages = 0;
  const results = [], apps = {}, packages = {}, discounts = {}, discountPcts = {};
  while (pages++ < 1000) {
    const r = unwrap(await fetchJson(detailedSalesUrl(key, date, sent)));
    const rows = Array.isArray(r.results) ? r.results : [];
    rows.forEach((x) => results.push(x));
    (r.app_info || []).forEach((a) => { apps[String(a.appid)] = a.app_name; });
    (r.package_info || []).forEach((p) => { packages[String(p.packageid)] = p.package_name; });
    discountInfo(r, discounts, discountPcts);
    const max = r.max_id == null ? sent : String(r.max_id);
    if (max === sent || !rows.length) break;
    sent = max;
  }
  return { date, results, apps, packages, discounts, discountPcts };
}

/**
 * Discount names and percentages from a GetDetailedSales response. Rows carry combined_discount_id; its name is in
 * combined_discount_info (combined_discount_name, total_discount_percentage, discount_ids), and the single discounts
 * it is made of are in discount_info (discountid, discount_description, discount_percentage).
 */
function discountInfo(r, names, pcts) {
  const single = {};
  (Array.isArray(r.discount_info) ? r.discount_info : []).forEach((d) => {
    if (d && d.discountid != null) single[String(d.discountid)] = String(d.discount_description || d.discount_name || '').trim();
  });
  const combined = Array.isArray(r.combined_discount_info) ? r.combined_discount_info : [];
  combined.forEach((c) => {
    const id = discountId(c && c.combined_discount_id);
    if (!id) return;
    const parts = (Array.isArray(c.discount_ids) ? c.discount_ids : []).map((x) => single[String(x)]).filter(Boolean);
    const name = String(c.combined_discount_name || '').trim() || parts.join(' + ');
    if (name) names[id] = name.slice(0, 200);
    if (c.total_discount_percentage != null) pcts[id] = pct(c.total_discount_percentage);
  });
  // Without combined_discount_info, a row's id can only be matched to a single discount
  if (!combined.length) Object.entries(single).forEach(([id, name]) => { if (name && discountId(id)) names[id] = name.slice(0, 200); });
}

/** A discount id as text; 0, empty or missing = '' (full price). */
function discountId(v) {
  const t = String(v == null ? '' : v).trim();
  return t === '' || t === '0' ? '' : t.slice(0, 40);
}

/** A discount percentage as a whole number 0-100 (a fraction such as 0.25 is read as 25 %). */
function pct(v) {
  let n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n < 1) n *= 100;
  return Math.min(100, Math.round(n));
}

/** A whole number of units; anything else = 0. */
const units = (v) => { const n = Number(v || 0); return Number.isFinite(n) ? Math.trunc(n) : 0; };

/** 'YYYY/MM/DD', 'YYYY-MM-DD' or 'YYYYMMDD' -> 'YYYY-MM-DD' */
function normDate(d) {
  const m = String(d == null ? '' : d).trim().match(/^(\d{4})[/-]?(\d{2})[/-]?(\d{2})$/);
  if (!m) throw new Error('Unexpected date from Steam: ' + String(d).slice(0, 20));
  return m[1] + '-' + m[2] + '-' + m[3];
}

/** Steam sends USD as strings with four decimals; store them as whole ten-thousandths so sums stay exact. */
function usd4(v) {
  const n = Number(v || 0);
  return Number.isFinite(n) ? Math.round(n * 10000) : 0;
}

/** Sales records -> database rows. Fields Steam leaves out are 0 or ''. */
function saleRows(day) {
  const date = normDate(day.date);
  const pcts = day.discountPcts || {};
  return day.results.map((x) => {
    const discount = discountId(x.combined_discount_id);
    return {
      date,
      line_item_type: x.line_item_type || '',
      appid: String(x.appid || x.primary_appid || ''),
      packageid: x.packageid ? String(x.packageid) : '',
      country: x.country_code || '',
      platform: x.platform || '',
      currency: x.currency || '',
      net_units: Number(x.net_units_sold || 0) | 0,
      gross_usd4: usd4(x.gross_sales_usd),
      returns_usd4: usd4(x.gross_returns_usd),
      tax_usd4: usd4(x.net_tax_usd),
      net_usd4: usd4(x.net_sales_usd),
      gross_units: units(x.gross_units_sold),
      returned_units: units(x.gross_units_returned),
      activated_units: units(x.gross_units_activated),
      discount_pct: pct(x.total_discount_percentage) || (discount && pcts[discount]) || 0,   // on the row, else from combined_discount_info
      discount_id: discount,
      sale_type: String(x.package_sale_type || '').slice(0, 64)
    };
  });
}

/** fetch() with retries on 429/5xx. Messages never contain the URL (it holds the key). */
async function fetchJson(url, { retries = 3, fetchImpl = globalThis.fetch } = {}) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetchImpl(url, { headers: { Accept: 'application/json' } });
    } catch (e) {
      if (attempt < retries) { await sleep(2000 * (attempt + 1)); continue; }
      throw new Error('Could not reach Steam (' + (e && e.code ? e.code : 'network error') + ').');
    }
    if (res.status === 200) return res.json();
    if ((res.status === 429 || res.status >= 500) && attempt < retries) { await sleep(2000 * (attempt + 1)); continue; }
    if (res.status === 401 || res.status === 403) throw new Error('Steam refused the key (HTTP ' + res.status + '). Check it is the Financial API Group key and that this server\'s address is allowed.');
    throw new Error('Steam answered HTTP ' + res.status + '.');
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { changedDates, salesForDate, saleRows, discountInfo, normDate, usd4, fetchJson, changedDatesUrl, detailedSalesUrl };
