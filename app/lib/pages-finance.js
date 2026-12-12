'use strict';
/*
 * The Finances page (/studio/finance) and its CSV download (/studio/finance.csv): a studio's sales from Steam, itch.io
 * and Epic Games Store as each store reports them, in US dollars. Every number comes from lib/finance.js, scoped to the
 * logged-in studio; charts come from lib/charts.js (server-rendered SVG, no scripts). The page changes nothing, so
 * viewers see it with its filters. A studio with Steam sales only sees exactly the page from before other stores.
 */
const fin = require('./finance');
const stores = require('./stores');
const charts = require('./charts');
const revenue = require('./revenue');
const games = require('./games');
const { layout, esc, money, when } = require('./pages');

/* ---------- formatting ---------- */

const commas = (s) => String(s).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
/** usd4 -> "$1,234.56" (or "-$12.00") */
function dollars(v4) {
  const s = fin.usd(v4);
  const neg = s[0] === '-';
  const [i, d] = s.replace('-', '').split('.');
  return (neg ? '-' : '') + '$' + commas(i) + '.' + d;
}
/** Dollars (a float, as charts get them) -> "$1,234.56", for chart tooltips. */
const dollarsOf = (v) => dollars(Math.round(Number(v) * 10000));
const count = (n) => commas(Math.round(Number(n) || 0));
const pctText = (r) => (r == null ? '–' : (Math.round(r * 1000) / 10).toFixed(1) + '%');
const d4 = (v4) => Number(v4 || 0) / 10000;       // usd4 -> dollars, for charts
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (d) => (d ? MONTHS[+d.slice(5, 7) - 1] + ' ' + +d.slice(8, 10) + ', ' + d.slice(0, 4) : '');
const span = (a, b) => (a === b ? day(a) : day(a) + ' to ' + day(b));
const TYPES = { Package: 'Package', MicroTxn: 'In-game purchase', Bundle: 'Bundle' };

/** "Steam", "Steam and itch.io", "Steam, itch.io and Epic Games Store" */
function storeWords(list) {
  const l = list.map(stores.label);
  return l.length < 2 ? l.join('') : l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1];
}

/**
 * The filter the numbers use: the page's filter, except that "all stores" when only one store has data reads that
 * store alone (so a studio with Steam sales only runs exactly the queries from before other stores).
 */
function dataFilter(f, info) {
  return f.store === 'all' && info.withData.length === 1 ? Object.assign({}, f, { store: info.withData[0] }) : f;
}

/* ---------- data ---------- */

/** Everything the page shows, for a studio and the page's query ({ game, period, from, to, store }). */
function view(db, studio, query) {
  const info = fin.info(db, studio.id, { stores: true });
  const all = games.list(db, studio.id);
  const f = fin.filterFor(db, studio.id, query || {}, 'all');   // no store, or an unknown one: every store
  const v = { info, games: all, f, demo: !!studio.demo_until };
  if (!info.anyData) return v;
  const fd = dataFilter(f, info);
  // The stores shown: the one picked, or every store with sales
  v.shown = f.store === 'all' ? info.withData : [f.store];
  v.steam = v.shown.includes('steam');
  const prev = fin.previous(fd);
  v.prev = prev;
  v.t = fin.totals(db, studio.id, fd);
  v.pt = fin.totals(db, studio.id, prev);
  v.step = fin.autoStep(f);
  v.series = fin.series(db, studio.id, fd, v.step);
  // Grouped bars get thin: per week once a period has more than a month of days
  v.barStep = v.step === 'day' && v.t.days > 31 ? 'week' : v.step;
  v.barSeries = v.barStep === v.step ? v.series : fin.series(db, studio.id, fd, v.barStep);
  // Sparklines show the trend: per day up to about three months, else whole weeks or months only (a week or month
  // that is only partly in the period would look like a drop)
  if (v.t.days <= 92) v.sparkSeries = v.step === 'day' ? v.series : fin.series(db, studio.id, fd, 'day');
  else {
    const whole = v.series.filter((p) => !partDays(p.period, v.step, f));
    v.sparkSeries = whole.length >= 2 ? whole : v.series;
  }
  // The payout in the studio's currency needs one game's cut and rate: the chosen game, or the studio's only game
  const game = f.game !== 'all' ? all.find((g) => g.id === f.game) : all.length === 1 ? all[0] : null;
  v.settings = game ? revenue.settings(db, game) : null;
  // Each store's net less that store's cut (Steam's from the game's settings, itch.io's and Epic's too)
  v.stores = fin.byStore(db, studio.id, fd);
  v.pay = fin.payout(v.t, v.settings || {}, v.stores);
  v.ppay = fin.payout(v.pt, v.settings || {}, fin.byStore(db, studio.id, prev));
  v.skipped = fin.skipped(db, studio.id, fd);
  v.countries = fin.byCountry(db, studio.id, fd);
  v.platforms = fin.byPlatform(db, studio.id, fd);
  v.products = fin.byProduct(db, studio.id, fd);
  v.discounts = fin.byDiscount(db, studio.id, fd);
  v.events = fin.saleEvents(db, studio.id, fd);
  return v;
}

/* A chart's week or month that is only partly in the period: how many of its days are in it (0 = all of them). */
const msOf = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const isoOf = (t) => new Date(t).toISOString().slice(0, 10);
function partDays(period, step, f) {
  if (step === 'day') return 0;
  const a = step === 'week' ? period : period + '-01';
  const b = step === 'week' ? isoOf(msOf(period) + 6 * 864e5) : isoOf(Date.UTC(+period.slice(0, 4), +period.slice(5, 7), 0));
  const from = a < f.from ? f.from : a, to = b > f.to ? f.to : b;
  const inside = Math.round((msOf(to) - msOf(from)) / 864e5) + 1, all = Math.round((msOf(b) - msOf(a)) / 864e5) + 1;
  return inside < all ? inside : 0;
}
/** "The first week (5 days) and the last week (1 day) are only partly in this period." or '' */
function edgeNote(series, step, f) {
  if (step === 'day' || !series.length) return '';
  const n = (d) => d + ' day' + (d === 1 ? '' : 's');
  const first = partDays(series[0].period, step, f), last = series.length > 1 ? partDays(series[series.length - 1].period, step, f) : 0;
  const parts = [];
  if (first) parts.push('the first ' + step + ' (' + n(first) + ')');
  if (last) parts.push('the last ' + step + ' (' + n(last) + ')');
  if (!parts.length) return '';
  const s = parts.join(' and ');
  return ' ' + s[0].toUpperCase() + s.slice(1) + (parts.length > 1 ? ' are' : ' is') + ' only partly in this period, so ' + (parts.length > 1 ? 'they look' : 'it looks') + ' lower.';
}

const isEmpty = (t) => !(t.gross4 || t.returns4 || t.tax4 || t.net4 || t.grossUnits || t.returnedUnits || t.netUnits || t.activatedUnits);

/* ---------- pieces ---------- */

/**
 * Change against the previous period: "▲ 12%" coloured good or bad (bad: refunds going up), "No change", or why
 * there is nothing to compare. o.bad = up is bad; o.neutral = neither (tax, Steam's cut).
 */
function delta(cur, prev, o = {}) {
  const vs = ' <span class="vs">vs previous period</span>';
  if (!prev && !cur) return '<p class="chg flat">No change' + vs + '</p>';
  if (!prev) return '<p class="chg flat">Nothing in the previous period</p>';
  const p = ((cur - prev) / Math.abs(prev)) * 100;
  const r = Math.abs(p) < 10 ? Math.round(Math.abs(p) * 10) / 10 : Math.round(Math.abs(p));
  if (!r) return '<p class="chg flat">No change' + vs + '</p>';
  const up = p > 0;
  const tone = o.neutral ? 'flat' : up !== !!o.bad ? 'good' : 'bad';
  return '<p class="chg ' + tone + '"><span aria-hidden="true">' + (up ? '▲' : '▼') + '</span><span class="sr">' + (up ? 'Up' : 'Down') + '</span> ' +
    (r >= 1000 ? commas(Math.round(r)) : r) + '%' + vs + '</p>';
}

function tile(label, value, o = {}) {
  return '<div class="kpi' + (o.cls ? ' ' + o.cls : '') + '"><h3 class="k-label">' + esc(label) + '</h3><p class="k-val">' + value + '</p>' +
    (o.sub ? '<p class="k-sub">' + o.sub + '</p>' : '') + (o.delta || '') +
    '<div class="k-spark">' + (o.spark || '') + '</div></div>';
}

function kpis(v) {
  const { t, pt, pay, ppay, settings, sparkSeries: s } = v;
  const unit = t.days <= 92 ? 'day' : v.step;
  const sp = (key, label, tone, scale = 1) => charts.spark({ values: s.map((p) => d4(p[key]) * scale), ariaLabel: label + ' per ' + unit, tone, format: (x) => charts.compact(x, '$') });
  const spu = (key, label, tone) => charts.spark({ values: s.map((p) => p[key]), ariaLabel: label + ' per ' + unit, tone });
  const was = pt.refundRate == null ? '' : ', was ' + pctText(pt.refundRate);
  const rate = settings && pay.usdRate !== 1 ? ', at 1 USD = ' + esc(String(pay.usdRate)) + ' ' + esc(settings.currency) : '';
  // One store: its cut's percentage (Steam's exactly as before); several: what the stores' cuts add up to
  const one = v.shown.length === 1 ? v.shown[0] : null;
  const onePct = one === 'steam' ? pay.cutPct : one ? stores.cutOf(settings || {}, one) : null;
  const keep = one ? 1 - onePct / 100 : t.net4 ? pay.payoutUsd4 / t.net4 : 1;
  const cutName = one ? stores.label(one) + '\'s cut' : 'the stores\' cut';
  const cutTitle = one ? cutName : 'The stores\' cut';   // store names keep their case ("itch.io")
  const cutSub = one ? esc(String(onePct)) + '% of net sales' : (pay.cuts || []).map((c) => esc(c.label) + ' ' + esc(String(c.cutPct)) + '%').join(', ') + ' of each store\'s net sales';
  const taxBy = v.steam && one ? 'Steam' : 'the stores';
  return '<div class="kpis">' +
    tile('Gross sales', dollars(t.gross4), { sub: 'What buyers paid, before refunds and tax', delta: delta(t.gross4, pt.gross4), spark: sp('gross4', 'Gross sales') }) +
    tile('Refunds', dollars(t.returns4), { cls: 'refund', sub: count(t.returnedUnits) + ' unit' + (t.returnedUnits === 1 ? '' : 's') + ' · ' + pctText(t.refundRate) + ' refund rate' + was,
      delta: delta(t.returns4, pt.returns4, { bad: true }), spark: sp('returns4', 'Refunds', 'refund') }) +
    tile('Tax', dollars(t.tax4), { sub: 'VAT and sales tax ' + (one && !v.steam ? stores.label(one) : taxBy) + ' collected', delta: delta(t.tax4, pt.tax4, { neutral: true }), spark: sp('tax4', 'Tax', 'muted') }) +
    tile('Net sales', dollars(t.net4), { cls: 'main', sub: 'Gross sales less refunds and tax', delta: delta(t.net4, pt.net4), spark: sp('net4', 'Net sales', '2') }) +
    tile(cutTitle + ' (estimate)', dollars(pay.cut4), { sub: cutSub, delta: delta(pay.cut4, ppay.cut4, { neutral: true }), spark: sp('net4', cutTitle, 'muted', 1 - keep) }) +
    tile('Your payout (estimate)', settings ? money(pay.payout, settings.currency) : dollars(pay.payoutUsd4), {
      sub: settings ? 'Net sales less ' + cutName + rate : 'In USD, ' + (one ? 'at a ' + esc(String(onePct)) + '% cut' : 'after each store\'s cut') + '. Pick one game to see it in your currency',
      delta: delta(pay.payoutUsd4, ppay.payoutUsd4), spark: sp('net4', 'Your payout', '1', keep) }) +
    tile('Units sold', count(t.grossUnits), { sub: count(t.netUnits) + ' after refunds', delta: delta(t.grossUnits, pt.grossUnits), spark: spu('grossUnits', 'Units sold') }) +
    tile('Units refunded', count(t.returnedUnits), { cls: 'refund', sub: pctText(t.grossUnits ? t.returnedUnits / t.grossUnits : null) + ' of units sold',
      delta: delta(t.returnedUnits, pt.returnedUnits, { bad: true }), spark: spu('returnedUnits', 'Units refunded', 'refund') }) +
    (v.steam ? tile('Key activations', count(t.activatedUnits), { sub: 'Steam keys activated: free or sold elsewhere, not Steam sales', delta: delta(t.activatedUnits, pt.activatedUnits) }) : '') +
    '</div>';
}

const per = { day: 'Per day', week: 'Per week (weeks start on Monday)', month: 'Per month' };
const moneyChart = { format: (x) => charts.compact(x, '$'), tipFormat: dollarsOf };

function section(title, inner, note) {
  return '<section class="panel fin-panel"><h2>' + esc(title) + '</h2>' + (note ? '<p class="muted">' + note + '</p>' : '') + inner + '</section>';
}

function table(head, rows, cls) {
  return '<div class="wrap fin-table"><table' + (cls ? ' class="' + cls + '"' : '') + '><tr>' + head.map((h, i) => '<th' + (i === 0 ? ' class="l"' : '') + '>' + esc(h) + '</th>').join('') + '</tr>' + rows.join('') + '</table></div>';
}
const rateOf = (r) => (r.gross4 > 0 ? r.returns4 / r.gross4 : null);

function body(v) {
  const { series: s, barSeries: b } = v;
  const labels = s.map((p) => p.period);
  const sales = charts.line(Object.assign({
    labels, ariaLabel: 'Gross sales, net sales and refunds, ' + per[v.step].toLowerCase(),
    series: [
      { key: 'gross', label: 'Gross sales', values: s.map((p) => d4(p.gross4)) },
      { key: 'net', label: 'Net sales', values: s.map((p) => d4(p.net4)) },
      { key: 'refunds', label: 'Refunds', values: s.map((p) => d4(p.returns4)) }
    ]
  }, moneyChart));
  const units = charts.bars({
    labels: b.map((p) => p.period), ariaLabel: 'Units sold and refunded, ' + per[v.barStep].toLowerCase(),
    series: [
      { key: 'sold', label: 'Units sold', values: b.map((p) => p.grossUnits) },
      { key: 'refunded', label: 'Units refunded', values: b.map((p) => p.returnedUnits) }
    ], format: (x) => charts.compact(x), tipFormat: (x) => count(x)
  });
  const refundRate = charts.line({
    labels, ariaLabel: 'Refund rate, ' + per[v.step].toLowerCase(),
    series: [{ key: 'refund-rate', label: 'Refund rate', values: s.map((p) => (p.gross4 > 0 ? (p.returns4 / p.gross4) * 100 : null)) }],
    format: (x) => (Math.round(x * 10) / 10) + '%', emptyText: 'No sales in this period'
  });

  // Countries: bars for the picture, the table for every number
  const countries = v.countries;
  const cRows = countries.map((c) => '<tr><td class="l b">' + esc(c.name) + '</td><td>' + dollars(c.gross4) + '</td><td>' + dollars(c.returns4) + '</td><td>' + pctText(rateOf(c)) + '</td>' +
    '<td class="b">' + dollars(c.net4) + '</td><td>' + count(c.grossUnits) + '</td></tr>');
  const countryBars = charts.hbars(Object.assign({ items: countries.map((c) => ({ label: c.name, value: d4(c.net4), sub: count(c.grossUnits) + ' sold' })), ariaLabel: 'Net sales by country' }, moneyChart));

  // Platforms in a fixed order and colour, whatever the period has
  const ORDER = { windows: ['1', 0], macos: ['2', 1], linux: ['3', 2], other: ['other', 3] };
  const plat = v.platforms.slice().sort((a, b2) => ORDER[a.platform][1] - ORDER[b2.platform][1])
    .map((p) => ({ label: p.label, value: d4(p.gross4), tone: ORDER[p.platform][0] }));
  const platforms = charts.share(Object.assign({ items: plat, ariaLabel: 'Gross sales by platform' }, moneyChart));

  // Full price first, then each discount from the smallest
  const disc = v.discounts.filter((d) => d.gross4 > 0).filter((d) => d.discountPct).map((d, i) => ({ label: d.discountPct + '% off', value: d4(d.gross4), tone: i < 4 ? String(i + 2) : 'other' }));
  const full = v.discounts.filter((d) => !d.discountPct).reduce((a, d) => a + d.gross4, 0);
  if (full > 0) disc.unshift({ label: 'Full price', value: d4(full), tone: '1' });
  const discounts = charts.share(Object.assign({ items: disc, ariaLabel: 'Gross sales at full price and at each discount' }, moneyChart));
  const discounted = v.t.gross4 ? v.t.discounted4 / v.t.gross4 : null;

  const several = v.shown.length > 1;
  const pRows = v.products.map((p) => '<tr><td class="l"><span class="b">' + esc(p.name) + '</span><br><span class="muted">' +
    (p.store && p.store !== 'steam' ? esc(stores.label(p.store)) + ' product · id ' + esc(p.productId)
      : (several ? 'Steam · ' : '') + esc(TYPES[p.lineItemType] || p.lineItemType || 'Product') + (p.appid ? ' · app ' + esc(p.appid) : '') + (p.packageid ? ' · package ' + esc(p.packageid) : '')) + '</span></td>' +
    '<td>' + dollars(p.gross4) + '</td><td>' + dollars(p.returns4) + '</td><td>' + pctText(rateOf(p)) + '</td><td class="b">' + dollars(p.net4) + '</td>' +
    '<td>' + count(p.grossUnits) + '</td><td>' + count(p.returnedUnits) + '</td>' + (v.steam ? '<td>' + count(p.activatedUnits) + '</td>' : '') + '</tr>');
  const eRows = v.events.map((e) => '<tr><td class="l b">' + esc(e.name) + '</td><td class="l">' + esc(span(e.first, e.last)) + '</td><td>' + (e.discountPct ? e.discountPct + '%' : '–') + '</td>' +
    '<td>' + dollars(e.gross4) + '</td><td class="b">' + dollars(e.net4) + '</td><td>' + count(e.grossUnits) + '</td></tr>');

  // Stores: shown when the page reads every store and more than one sold something in the period
  let storesSec = '';
  if (v.f.store === 'all' && v.stores.length > 1) {
    const tones = { steam: '1', itch: '2', epic: '3' };
    const pie = charts.share(Object.assign({ items: v.stores.map((st) => ({ label: st.label, value: d4(st.net4), tone: tones[st.store] })), ariaLabel: 'Net sales by store' }, moneyChart));
    const cutOf = (st) => (v.pay.cuts || []).find((c) => c.store === st.store) || { cutPct: 0, payoutUsd4: st.net4 };
    const sRows = v.stores.map((st) => '<tr><td class="l b">' + esc(st.label) + '</td><td>' + dollars(st.gross4) + '</td><td>' + dollars(st.returns4) + '</td><td>' + dollars(st.tax4) + '</td>' +
      '<td class="b">' + dollars(st.net4) + '</td><td>' + esc(String(cutOf(st).cutPct)) + '%</td><td>' + dollars(cutOf(st).payoutUsd4) + '</td><td>' + count(st.grossUnits) + '</td></tr>');
    storesSec = '<section class="fin-sec"><h2>Stores</h2><div class="panel fin-panel"><p class="muted">Net sales by store.</p>' + pie + '</div>' +
      table(['Store', 'Gross sales', 'Refunds', 'Tax', 'Net sales', 'Store\'s cut', 'Payout (estimate, USD)', 'Units sold'], sRows) + '</section>';
  }
  const steamOnly = several ? ' Steam sales only: itch.io and Epic don\'t report discounts.' : '';

  return kpis(v) + storesSec +
    section('Sales over time', sales, per[v.step] + '. Hover over the chart for each ' + v.step + '\'s amounts.' + edgeNote(s, v.step, v.f)) +
    '<div class="grid">' + section('Units sold and refunded', units, per[v.barStep] + '.' + edgeNote(b, v.barStep, v.f)) + section('Refund rate', refundRate, per[v.step] + ': refunds as a share of gross sales.') + '</div>' +
    '<section class="fin-sec"><h2>Countries</h2>' + (countries.length
      ? '<div class="panel fin-panel">' + '<p class="muted">Net sales, best first.</p>' + countryBars + '</div>' +
        table(['Country', 'Gross sales', 'Refunds', 'Refund rate', 'Net sales', 'Units sold'], cRows)
      : '<p class="panel muted">No sales by country in this period.</p>') + '</section>' +
    (v.steam ? '<div class="grid">' + section('Platforms', platforms, 'Gross sales by operating system.') +
      section('Discounts', discounts, 'Gross sales at full price and at each discount' + (discounted ? ': ' + pctText(discounted) + ' was sold at a discount.' : '. Nothing was sold at a discount in this period.') + steamOnly) + '</div>'
      : section('Platforms', platforms, 'Gross sales by operating system, where the store reports it.')) +
    '<section class="fin-sec"><h2>Products</h2><p class="muted">' + (v.steam ? 'The base game, DLC, soundtracks and in-game purchases' : 'Each ' + esc(storeWords(v.shown)) + ' product') +
      (several ? ', with itch.io and Epic products as the store names them' : '') + ', best net sales first.</p>' +
    (pRows.length ? table(['Product', 'Gross sales', 'Refunds', 'Refund rate', 'Net sales', 'Units sold', 'Units refunded'].concat(v.steam ? ['Key activations'] : []), pRows) : '<p class="panel muted">No products sold in this period.</p>') + '</section>' +
    (v.steam ? '<section class="fin-sec"><h2>Sale events</h2><p class="muted">Sales made during a Steam discount, newest first. Dates are the days with sales in this period.</p>' +
      (eRows.length ? table(['Sale', 'Dates', 'Discount', 'Gross sales', 'Net sales', 'Units sold'], eRows) : '<p class="panel muted">No sales at a Steam discount in this period.</p>') + '</section>' : '');
}

/** The CSV link for a filter: the same game, period and store. */
function csvHref(f) {
  const q = new URLSearchParams({ game: String(f.game), period: f.period });
  if (f.period === 'custom') { q.set('from', f.from); q.set('to', f.to); }
  if (f.store && f.store !== 'all') q.set('store', f.store);
  return '/studio/finance.csv?' + q.toString();
}

function filters(v) {
  const { f } = v;
  const several = v.games.length > 1;
  // The store select lists only the stores with sales, and only when there is a choice
  const withData = (v.info.withData || []);
  const storeSel = withData.length > 1 ? '<label class="f">Store<select class="input" name="store">' +
    '<option value="all"' + (f.store === 'all' ? ' selected' : '') + '>All stores</option>' +
    withData.map((k) => '<option value="' + esc(k) + '"' + (f.store === k ? ' selected' : '') + '>' + esc(stores.label(k)) + '</option>').join('') + '</select></label>' : '';
  const periods = ['30d', '90d', '12m', 'ytd', 'all'].map((k) => '<button class="btn btn-sm' + (f.period === k ? ' btn-primary' : '') + '" type="submit" name="period" value="' + k + '"' +
    (f.period === k ? ' aria-pressed="true"' : ' aria-pressed="false"') + '>' + esc(fin.PERIODS[k]) + '</button>').join('');
  return '<form class="panel fbar" method="get" action="/studio/finance" aria-label="Filters">' +
    (several || storeSel ? '<div class="fb-game">' + (several ? '<label class="f">Game<select class="input" name="game">' +
      '<option value="all"' + (f.game === 'all' ? ' selected' : '') + '>All games</option>' +
      v.games.map((g) => '<option value="' + Number(g.id) + '"' + (f.game === g.id ? ' selected' : '') + '>' + esc(g.name) + '</option>').join('') + '</select></label>' : '') + storeSel +
      '<button class="btn btn-sm" type="submit" name="period" value="' + esc(f.period) + '">Show</button></div>' : '') +
    '<div class="fb-periods"><span class="fb-label" id="fb-period">Period</span><div class="periods" role="group" aria-labelledby="fb-period">' + periods + '</div></div>' +
    '<div class="fb-custom"><label class="f">From<input class="input" type="date" name="from" value="' + esc(f.from) + '"></label>' +
    '<label class="f">To<input class="input" type="date" name="to" value="' + esc(f.to) + '"></label>' +
    '<button class="btn btn-sm' + (f.period === 'custom' ? ' btn-primary' : '') + '" type="submit" name="period" value="custom">Show these dates</button></div></form>';
}

function footer(v, withCsv) {
  const { info } = v;
  const st = info.stores || { steam: { hasData: info.hasData, connected: info.connected }, itch: {}, epic: {} };
  const lines = [];
  if (v.demo) lines.push('Sample sales made up for the demo: the demo can\'t connect to Steam' + (st.itch.hasData || st.epic.hasData ? ' or itch.io, but you can import an Epic report on the Studio page.' : '.'));
  else {
    // A studio without Steam (no key, no sales) isn't told about Steam here
    if (st.steam.hasData || st.steam.connected || (!st.itch.hasData && !st.epic.hasData)) {
      lines.push(info.lastOk ? 'Last Steam sync: ' + when(info.lastOk) + '. Dioba syncs every morning.'
        : info.connected ? 'Steam is connected; the first sync hasn\'t finished yet.' : 'Steam isn\'t connected: these are the sales synced before.');
    }
    if (st.itch.hasData || st.itch.connected) {
      lines.push(st.itch.lastOk ? 'Last itch.io sync: ' + when(st.itch.lastOk) + '. itch.io only tells lifetime totals, so a day\'s sales are the change since the sync before.'
        : st.itch.connected ? 'itch.io is connected; the first sync hasn\'t finished yet.' : 'itch.io isn\'t connected: these are the sales synced before.');
    }
    if (st.epic.hasData) lines.push('Epic Games Store sales come from the reports you import on the Studio page.');
  }
  const many = (info.withData || []).length > 1;
  return '<footer class="fin-foot">' + lines.map((l) => '<p class="muted">' + l + '</p>').join('') +
    (withCsv ? '<p><a class="btn btn-sm" href="' + esc(csvHref(v.f)) + '" download>Download these sales (CSV)</a> <span class="muted">One row per day, product, country and platform, as ' +
      (many ? 'each store reports them' : esc(stores.label(v.shown && v.shown.length === 1 ? v.shown[0] : 'steam')) + ' reports them') + '.</span></p>' : '') + '</footer>';
}

/** The intro under the heading: which stores' sales the page shows, and whose dates. Steam alone: the words from before. */
function introText(v) {
  const shown = v.shown || ['steam'];
  if (shown.length === 1 && shown[0] === 'steam') {
    return 'Your Steam sales as Steam reports them, in US dollars, by Steam\'s dates (Pacific time). Steam\'s cut and your payout are estimates.';
  }
  const dates = { steam: 'Steam\'s dates are Pacific time', itch: 'itch.io sales are dated the day Dioba\'s daily sync saw them (UTC)', epic: 'Epic\'s are the dates in the reports you import' };
  const cut = shown.length === 1 ? stores.label(shown[0]) + '\'s cut' : 'The stores\' cut';
  return 'Your ' + storeWords(shown) + ' sales as ' + (shown.length === 1 ? stores.label(shown[0]) + ' reports them' : 'each store reports them') + ', in US dollars. ' +
    shown.map((k) => dates[k]).join('; ') + '. ' + cut + ' and your payout are estimates.';
}

/** "Left out: itch.io sales in EUR (12.00 EUR net, 3 rows). ..." or '' */
function skippedNote(v) {
  if (!v.skipped || !v.skipped.length) return '';
  const parts = v.skipped.map((x) => esc(x.label) + ' sales in ' + esc(x.currency) + ' (' + esc(fin.usd(x.net4) + ' ' + x.currency) + ' net, ' + count(x.rows) + ' row' + (x.rows === 1 ? '' : 's') + ')');
  return '<p class="notice" role="status"><b>Left out:</b> ' + parts.join('; ') + '. This page is in US dollars, so sales in other currencies aren\'t counted in it.</p>';
}

/** The page. v from view(); opts: { studio, csrf, games } for the layout. */
function financePage(v, opts) {
  const { studio } = opts;
  const intro = '<h1 class="h1">Finances</h1><p class="muted fin-intro">' + esc(introText(v)) + '</p>';
  const lopts = Object.assign({ finance: true, readOnlyPage: true, css: charts.CSS + CSS }, opts);
  if (!(v.info.anyData != null ? v.info.anyData : v.info.hasData)) {
    const canChange = studio.role !== 'viewer';
    const text = v.info.connected
      ? '<h2>Your Steam sales are on their way</h2><p>Steam is connected. Your sales show here after the first sync: refresh in a few minutes.</p>'
      : '<h2>Connect Steam to see your finances</h2><p>Once Steam is connected, this page shows your gross sales, refunds, tax and net sales, by country, platform and product, ' +
        'with the change from the period before. Dioba imports your sales from Steam every morning.</p>' +
        (canChange ? '<p><a class="btn btn-primary btn-sm" href="/studio/">Connect Steam on the Studio page</a></p>' : '<p>Ask the studio\'s owner to connect Steam on the <a href="/studio/">Studio</a> page.</p>');
    return layout('Finances', intro + '<section class="panel fin-empty">' + text +
      '<p class="muted">You can also connect itch.io or import Epic Games Store reports on the Studio page. Sales reports you import as CSV files on a game\'s Revenue page aren\'t shown here: ' +
      'this page only uses the stores\' own data.</p></section>', lopts);
  }
  const { f, prev } = v;
  const refill = v.info.refilling && v.steam ? '<p class="notice warn" role="status"><b>Steam history is being refilled.</b> Dioba is downloading your whole Steam history again to add refunds, units and discounts. Numbers fill in over the next syncs.</p>' : '';
  const n = v.t.days;
  const where = '<p class="fin-period"><b>' + esc(span(f.from, f.to)) + '</b>' + (v.games.length > 1 ? ' · ' + esc(f.gameName) : '') +
    ((v.info.withData || []).length > 1 ? ' · ' + esc(f.store === 'all' ? 'All stores' : stores.label(f.store)) : '') +
    ' <span class="muted">· ' + count(n) + ' day' + (n === 1 ? '' : 's') + ', compared with the ' + (n === 1 ? 'day' : count(n) + ' days') + ' before (' + esc(span(prev.from, prev.to)) + ')</span></p>';
  if (isEmpty(v.t)) {
    const which = v.shown.length === 1 ? stores.label(v.shown[0]) + ' sales' : 'sales';
    return layout('Finances', intro + refill + filters(v) + where + skippedNote(v) +
      '<section class="panel fin-empty"><h2>No ' + esc(which) + ' in this period</h2><p>Nothing was sold or refunded ' + esc(f.game === 'all' ? '' : 'for ' + f.gameName + ' ') + 'from ' + esc(span(f.from, f.to)) +
      '. Try a longer period, or <a href="/studio/finance?period=all' + (f.game === 'all' ? '' : '&amp;game=' + Number(f.game)) + (f.store === 'all' ? '' : '&amp;store=' + esc(f.store)) + '">all time</a>.</p></section>' + footer(v, false), lopts);
  }
  return layout('Finances', intro + refill + filters(v) + where + skippedNote(v) + body(v) + footer(v, true), lopts);
}

/* ---------- CSV ---------- */

const COLUMNS = ['date', 'appid', 'app_name', 'packageid', 'package_name', 'line_item_type', 'country', 'platform', 'currency', 'gross_units', 'returned_units', 'net_units',
  'activated_units', 'discount_pct', 'gross_usd', 'returns_usd', 'tax_usd', 'net_usd'];

/** One CSV cell: text that a spreadsheet would run as a formula (= + - @, tab, CR) gets a leading ' unless it is a plain number. */
function cell(v) {
  let s = String(v == null ? '' : v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

// With itch.io or Epic sales: which store, and the store's own product id and name (Steam rows leave those empty)
const STORE_COLUMNS = ['date', 'store', 'appid', 'app_name', 'packageid', 'package_name', 'product_id', 'product_name'].concat(COLUMNS.slice(5));

/**
 * The filtered daily rows as CSV: { filename, body } (UTF-8 with a BOM so spreadsheets read accents right). A studio
 * with Steam sales only gets the same file as before; with other stores the file has a store column (and rows in
 * other currencies than USD are left out, as on the page).
 */
function csv(db, studioId, query) {
  const info = fin.info(db, studioId, { stores: true });
  const f = fin.filterFor(db, studioId, query || {}, 'all');
  const fd = dataFilter(f, info);
  const multi = info.withData.some((k) => k !== 'steam');
  const cols = multi ? STORE_COLUMNS : COLUMNS;
  const lines = [cols.join(',')].concat(fin.rows(db, studioId, fd).map((r) => cols.map((c) => cell(c === 'store' ? r.store || 'steam' : r[c])).join(',')));
  const name = !multi ? 'steam' : f.store === 'all' ? 'sales' : f.store;
  return { filename: 'dioba-' + name + '-' + f.from + '-' + f.to + '.csv', body: '﻿' + lines.join('\r\n') + '\r\n', filter: f };
}

/* ---------- styles ---------- */

const CSS = `
  .fin-intro { margin: 0 0 var(--s-4); max-width: 46rem; }
  .fbar { display: flex; flex-wrap: wrap; align-items: flex-end; gap: var(--s-4) var(--s-6); margin: var(--s-4) 0; }
  .fbar > div { display: flex; flex-wrap: wrap; align-items: flex-end; gap: var(--s-2) var(--s-3); min-width: 0; max-width: 100%; }
  .fb-periods { flex-direction: column; align-items: flex-start !important; gap: 4px !important; }
  .fb-label { font-size: var(--t-small); font-weight: 600; }
  .periods { display: flex; flex-wrap: wrap; gap: 6px; }
  .fin-period { margin: var(--s-4) 0; }
  .kpis { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--s-3); margin: var(--s-4) 0 var(--s-6); }
  .kpi { background: var(--surface); border: 1px solid var(--line); border-radius: var(--r-lg); padding: var(--s-4); min-width: 0; display: flex; flex-direction: column; }
  .kpi.main { border-color: var(--ink-soft); }
  .kpi .k-label { font-size: var(--t-small); font-weight: 600; color: var(--ink-soft); margin: 0; font-family: inherit; }
  .kpi .k-val { font-size: 1.5rem; font-weight: 700; line-height: 1.25; margin: 4px 0 2px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  .kpi .k-sub { font-size: .8rem; color: var(--ink-soft); margin: 0 0 6px; }
  .kpi .chg { font-size: .8rem; font-weight: 600; margin: auto 0 0; }
  .kpi .k-spark { margin-top: var(--s-2); min-height: 32px; }
  .chg.good { color: #1D6B6C; } .chg.bad { color: var(--error); } .chg.flat { color: var(--ink-soft); font-weight: 400; }
  .chg .vs { font-weight: 400; color: var(--ink-soft); }
  .fin-panel { margin: 0 0 var(--s-5); }
  .grid > .fin-panel { margin: 0; }
  .fin-panel > .muted { margin: -4px 0 var(--s-3); }
  .fin-sec { margin: var(--s-6) 0; }
  .fin-sec > .fin-panel { margin-bottom: var(--s-3); }
  .fin-sec > .muted { margin: -4px 0 var(--s-3); }
  .fin-table td .muted { font-size: .78rem; }
  .fin-empty { margin: var(--s-4) 0; max-width: 46rem; }
  .fin-foot { margin-top: var(--s-6); padding-top: var(--s-4); border-top: 1px solid var(--line); }
  .fin-foot p { margin: 0 0 var(--s-2); }
  @media (max-width: 860px) { .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  @media (max-width: 340px) { .kpis { grid-template-columns: minmax(0, 1fr); } }
  @media (max-width: 600px) { .kpi .k-val { font-size: 1.2rem; } .kpi { padding: var(--s-3); } }
  @media print { .fbar, .fin-foot .btn { display: none !important; } }
`;

module.exports = { view, financePage, csv, cell, dollars, delta, csvHref };
