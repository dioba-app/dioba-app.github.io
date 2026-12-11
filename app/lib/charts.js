'use strict';
/*
 * Server-rendered charts: pure functions that return SVG/HTML strings. No JavaScript runs in the browser (the app's CSP
 * forbids inline scripts), so hover detail is the native tooltip of an SVG <title> (or a title attribute on HTML bars).
 *
 * Responsive without JS: line() and bars() render the same chart at five viewBox widths and CSS container queries show
 * the one that fits the chart's own width, so text stays about 10-15 px and x labels thin out on phones.
 * Colours are CSS custom properties (see CSS below); every text a caller passes goes through esc().
 *
 * Colours follow the series, never its rank: series take slots 1..5 in the order given, except a series whose key or
 * label says refund/return (tone "refund") or "Other" (tone "other"); pass `tone` to pin one.
 */

const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const num = (v) => (v == null || v === '' ? null : fin(+v) ? +v : null);
const r1 = (n) => Math.round(n * 10) / 10;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

let uid = 0;
const nextId = () => 'chart-' + (++uid).toString(36);

/* 1234 -> "1.2K", 12345 -> "12.3K", 2500000 -> "2.5M"; compact(-1500, '$') -> "-$1.5K". Non-numbers -> "–". */
function compact(n, prefix = '') {
  n = num(n);
  if (n == null) return '–';
  const sign = n < 0 ? '-' : '';
  const units = ['', 'K', 'M', 'B', 'T'];
  const digits = (v, i) => (i === 0 ? (Number.isInteger(v) ? 0 : v < 10 ? 2 : v < 100 ? 1 : 0) : v < 100 ? 1 : 0);
  const round = (v, i) => +v.toFixed(digits(v, i));
  let v = Math.abs(n);
  let i = 0;
  while (i < units.length - 1 && round(v, i) >= 1000) { v /= 1000; i++; }
  const out = round(v, i);
  return (out === 0 ? '' : sign) + prefix + String(out) + units[i];
}

/* Full number with thousands separators, up to 2 decimals: 12345.678 -> "12,345.68". */
const full = (n) => (num(n) == null ? '–' : num(n).toLocaleString('en-US', { maximumFractionDigits: 2 }));

/* ---------- colour slots ---------- */

const TONES = ['1', '2', '3', '4', '5', 'refund', 'other', 'muted'];
function tones(list) {
  let slot = 0;
  return list.map((s) => {
    const t = s && s.tone != null ? String(s.tone) : '';
    if (TONES.includes(t)) return t;
    const key = String((s && s.key) || ''), label = String((s && s.label) || '');
    if (/refund|return/i.test(key) || /refund|return/i.test(label)) return 'refund';
    if (/^other\b/i.test(key) || /^other\b/i.test(label)) return 'other';
    slot++;
    return slot <= 5 ? String(slot) : 'other';
  });
}

/* ---------- small helpers ---------- */

function empty(ariaLabel, text = 'No data for this period') {
  return '<figure class="chart chart-empty" role="img" aria-label="' + esc((ariaLabel ? ariaLabel + ': ' : '') + text) + '"><p>' + esc(text) + '</p></figure>';
}

/* Approximate rendered width of a string in viewBox units (system sans; digits ~0.56em). */
const textW = (s, size = 12.5, bold = false) => String(s).length * size * (bold ? 0.6 : 0.56);

function niceStep(raw) {
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}

/* Y scale that always includes 0, with clean ticks. All zeros -> just the 0 line. */
function yScale(lo, hi, count) {
  lo = Math.min(0, lo);
  hi = Math.max(0, hi);
  if (lo === hi) return { lo: -1, hi: 1, ticks: [0] }; // all zeros: the 0 line mid-height
  const step = niceStep((hi - lo) / count);
  const a = Math.floor(lo / step + 1e-9) * step;
  const b = Math.ceil(hi / step - 1e-9) * step;
  const ticks = [];
  for (let k = 0; a + k * step <= b + step / 2; k++) ticks.push(+(a + k * step).toPrecision(12));
  return { lo: a, hi: b, ticks };
}

/* Labels: 'YYYY-MM-DD' days or weeks, 'YYYY-MM' months, anything else as given. */
function timeKind(labels) {
  if (labels.length && labels.every((l) => /^\d{4}-\d{2}$/.test(l))) return 'month';
  if (labels.length && labels.every((l) => /^\d{4}-\d{2}-\d{2}$/.test(l))) {
    if (labels.length > 1 && (Date.parse(labels[1]) - Date.parse(labels[0])) / 864e5 >= 6) return 'week';
    return 'day';
  }
  return 'text';
}
function shortLabel(l, kind, withYear) {
  if (kind === 'month') return MONTHS[+l.slice(5, 7) - 1] + (withYear ? ' ' + l.slice(0, 4) : '');
  if (kind === 'day' || kind === 'week') return MONTHS[+l.slice(5, 7) - 1] + ' ' + +l.slice(8, 10);
  return l.length > 14 ? l.slice(0, 13) + '…' : l;
}
function longLabel(l, kind) {
  if (kind === 'month') return MONTHS[+l.slice(5, 7) - 1] + ' ' + l.slice(0, 4);
  if (kind === 'day') return MONTHS[+l.slice(5, 7) - 1] + ' ' + +l.slice(8, 10) + ', ' + l.slice(0, 4);
  if (kind === 'week') return 'Week of ' + MONTHS[+l.slice(5, 7) - 1] + ' ' + +l.slice(8, 10) + ', ' + l.slice(0, 4);
  return l;
}
const STEPS = { day: [1, 2, 3, 7, 14, 21, 28, 42, 56, 91, 182, 364], week: [1, 2, 3, 4, 6, 8, 13, 26, 52, 104], month: [1, 2, 3, 4, 6, 12, 24, 60, 120] };

/* Which x labels to print: always the last, then every `step` back. */
function pickX(n, kind, room, widest) {
  const fit = Math.max(1, Math.floor(room / (widest + 14)));
  const need = Math.ceil(n / fit);
  const step = (STEPS[kind] || []).find((s) => s >= need) || need;
  const keep = new Set();
  for (let i = n - 1; i >= 0; i -= step) keep.add(i);
  return keep;
}

/* The five renderings; the CSS shows the one whose width range holds the chart's container width (see CSS). */
const VARIANTS = [
  { name: 'xs', w: 300, ticks: 4 }, // container < 360 px (phones)
  { name: 's', w: 420, ticks: 4 }, // 360-519
  { name: 'm', w: 600, ticks: 5 }, // 520-759 (also the fallback without container queries)
  { name: 'l', w: 820, ticks: 5 }, // 760-999
  { name: 'x', w: 1080, ticks: 5 }, // >= 1000
];

function legend(series, kind = 'box') {
  const list = (series || []).filter(Boolean);
  if (!list.length) return '';
  const t = tones(list);
  return '<ul class="chart-legend">' + list.map((s, i) => '<li><i class="key key-' + (kind === 'line' ? 'line' : 'box') + ' t-' + t[i] + '" aria-hidden="true"></i>' + esc(s.label != null ? s.label : s.key) + '</li>').join('') + '</ul>';
}

function svgOpen(v, id, height, title, desc) {
  return '<svg class="cv cv-' + v.name + '" viewBox="0 0 ' + v.w + ' ' + height + '" role="img" aria-labelledby="' + id + '-' + v.name + 't ' + id + '-' + v.name + 'd">' +
    '<title id="' + id + '-' + v.name + 't">' + esc(title) + '</title><desc id="' + id + '-' + v.name + 'd">' + esc(desc) + '</desc>';
}

/* Shared frame: gutters from the tick and end labels, then the gridlines, y ticks and x labels. */
function frame(v, o) {
  const tickTxt = o.y.ticks.map((t) => o.axisFormat(t));
  const left = Math.ceil(Math.max(...tickTxt.map((t) => textW(t))) + 10);
  const right = Math.ceil(Math.max(o.rightMin || 10, ...(o.endTxt || []).map((t) => textW(t, 13, true) + 14)));
  const top = o.top || 12, bottom = 26;
  const pw = v.w - left - right, ph = o.height - top - bottom;
  const n = o.labels.length;
  const slot = pw / n;
  const X = (i) => left + slot * (i + 0.5);
  const Y = (val) => top + (ph * (o.y.hi - val)) / (o.y.hi - o.y.lo);
  let s = '<g class="axis">';
  o.y.ticks.forEach((t, k) => {
    const y = r1(Y(t));
    s += '<line class="' + (t === 0 ? 'base' : 'grid') + '" x1="' + left + '" x2="' + r1(left + pw) + '" y1="' + y + '" y2="' + y + '"/>' +
      '<text class="ytick" x="' + (left - 8) + '" y="' + r1(y + 4) + '" text-anchor="end">' + esc(tickTxt[k]) + '</text>';
  });
  const texts = o.labels.map((l, i) => (o.labelFormat ? String(o.labelFormat(l, i)) : shortLabel(l, o.kind, false)));
  const widest = Math.max(...texts.map((t) => textW(t)), o.kind === 'month' ? textW('Jan 2026') : 0);
  const keep = pickX(n, o.kind, pw, widest);
  const shown = [...keep].sort((a, b) => a - b);
  shown.forEach((i, k) => {
    let t = texts[i];
    if (!o.labelFormat && o.kind === 'month' && (k === 0 || o.labels[i].slice(0, 4) !== o.labels[shown[k - 1]].slice(0, 4))) t = shortLabel(o.labels[i], 'month', true);
    const w = textW(t);
    let x = X(i), anchor = 'middle';
    if (x + w / 2 > v.w - 2) { x = v.w - 2; anchor = 'end'; }
    if (x - w / 2 < 2) { x = 2; anchor = 'start'; }
    s += '<text class="xtick" x="' + r1(x) + '" y="' + r1(top + ph + 18) + '" text-anchor="' + anchor + '">' + esc(t) + '</text>';
  });
  s += '</g>';
  return { s, left, right, top, pw, ph, slot, X, Y };
}

function prep(opts, chartName) {
  const labels = Array.isArray(opts.labels) ? opts.labels.map((l) => String(l == null ? '' : l)) : [];
  const raw = (Array.isArray(opts.series) ? opts.series : []).filter((s) => s && Array.isArray(s.values));
  const series = raw.map((s) => ({ key: s.key, label: s.label != null ? String(s.label) : String(s.key || ''), area: s.area, values: labels.map((_, i) => num(s.values[i])) }));
  const t = tones(raw);
  series.forEach((s, i) => { s.tone = t[i]; });
  const format = typeof opts.format === 'function' ? opts.format : compact;
  const has = labels.length > 0 && series.some((s) => s.values.some((v) => v != null));
  return {
    labels, series, has, kind: timeKind(labels),
    format,
    tipFormat: typeof opts.tipFormat === 'function' ? opts.tipFormat : typeof opts.format === 'function' ? opts.format : full,
    axisFormat: typeof opts.axisFormat === 'function' ? opts.axisFormat : typeof opts.format === 'function' ? opts.format : null,
    labelFormat: typeof opts.labelFormat === 'function' ? opts.labelFormat : null,
    ariaLabel: String(opts.ariaLabel || chartName),
  };
}

/* Default axis ticks: in full under 10,000, compact on an axis that reaches it - one style per axis. */
const autoAxis = (y) => (Math.max(...y.ticks.map(Math.abs)) < 10000 ? full : (t) => compact(t));

function tipFor(c, i) {
  return longLabel(c.labels[i], c.kind) + c.series.map((s) => '\n' + s.label + ': ' + (s.values[i] == null ? '–' : c.tipFormat(s.values[i]))).join('');
}

function describe(c) {
  const span = c.labels.length > 1 ? ' from ' + longLabel(c.labels[0], c.kind) + ' to ' + longLabel(c.labels[c.labels.length - 1], c.kind) : ' for ' + longLabel(c.labels[0], c.kind);
  return c.labels.length + ' periods' + span + '. ' + c.series.map((s) => {
    const pts = s.values.map((v, i) => [v, i]).filter((p) => p[0] != null);
    if (!pts.length) return s.label + ': no data.';
    const last = pts[pts.length - 1], hi = pts.reduce((a, b) => (b[0] > a[0] ? b : a)), lo = pts.reduce((a, b) => (b[0] < a[0] ? b : a));
    return s.label + ': latest ' + c.tipFormat(last[0]) + ', highest ' + c.tipFormat(hi[0]) + ' (' + longLabel(c.labels[hi[1]], c.kind) + '), lowest ' + c.tipFormat(lo[0]) + '.';
  }).join(' ');
}

function wrap(cls, inner, c, legendKind, opts) {
  const showLegend = opts.legend !== false && c.series.length > 1;
  return '<figure class="chart ' + cls + '">' + inner + (showLegend ? legend(c.series, legendKind) : '') + '</figure>';
}

/* ---------- line ---------- */

/*
 * line({ labels, series: [{ key, label, values, tone?, area? }], format, tipFormat?, axisFormat?, labelFormat?, ariaLabel,
 *        height = 260, legend = true })
 * Multi-series lines over time. A single series gets an area wash (or any series with area: true). The last value of
 * each series is labelled at the right end (labels that would collide are dropped - the legend and tooltip carry them).
 */
function line(opts = {}) {
  const c = prep(opts, 'Line chart');
  if (!c.has) return empty(c.ariaLabel, opts.emptyText);
  const height = Math.max(120, num(opts.height) || 260);
  const all = c.series.flatMap((s) => s.values).filter((v) => v != null);
  const id = nextId();
  const desc = describe(c);
  const singleArea = c.series.length === 1;
  const lastPts = c.series.map((s) => { for (let i = s.values.length - 1; i >= 0; i--) if (s.values[i] != null) return i; return -1; });
  const endTxt = c.series.map((s, k) => (lastPts[k] >= 0 ? c.format(s.values[lastPts[k]]) : ''));
  let out = '';
  for (const v of VARIANTS) {
    const y = yScale(Math.min(...all), Math.max(...all), v.ticks);
    const f = frame(v, { y, labels: c.labels, kind: c.kind, height, axisFormat: c.axisFormat || autoAxis(y), labelFormat: c.labelFormat, endTxt, rightMin: 12 });
    const base = f.Y(Math.min(Math.max(0, y.lo), y.hi));
    let marks = '';
    c.series.forEach((s, k) => {
      const segs = [];
      let cur = [];
      s.values.forEach((val, i) => { if (val == null) { if (cur.length) segs.push(cur); cur = []; } else cur.push([r1(f.X(i)), r1(f.Y(val)), i]); });
      if (cur.length) segs.push(cur);
      const area = s.area === true || (s.area !== false && singleArea);
      let g = '';
      for (const seg of segs) {
        const d = 'M' + seg.map((p) => p[0] + ',' + p[1]).join('L');
        if (area && seg.length > 1) g += '<path class="ar" d="' + d + 'L' + seg[seg.length - 1][0] + ',' + r1(base) + 'L' + seg[0][0] + ',' + r1(base) + 'Z"/>';
        if (seg.length > 1) g += '<path class="ln" d="' + d + '"/>';
        else if (seg[0][2] !== lastPts[k]) g += '<circle class="pt" cx="' + seg[0][0] + '" cy="' + seg[0][1] + '" r="2.5"/>';
      }
      marks += '<g class="s t-' + s.tone + '">' + g + '</g>';
    });
    // End dots and labels: label in series order, skipping any that would overlap one already placed.
    const placed = [];
    let ends = '';
    c.series.forEach((s, k) => {
      const i = lastPts[k];
      if (i < 0) return;
      const x = r1(f.X(i)), yy = r1(f.Y(s.values[i]));
      ends += '<circle class="dot t-' + s.tone + '" cx="' + x + '" cy="' + yy + '" r="4"/>';
      const ly = Math.min(Math.max(yy + 4, f.top + 4), f.top + f.ph + 4);
      if (placed.some((p) => Math.abs(p - ly) < 14)) return;
      placed.push(ly);
      ends += '<text class="end" x="' + r1(f.X(c.labels.length - 1) + 10) + '" y="' + r1(ly) + '">' + esc(endTxt[k]) + '</text>';
    });
    let hits = '';
    c.labels.forEach((_, i) => { hits += '<rect class="hit" x="' + r1(f.left + f.slot * i) + '" y="' + f.top + '" width="' + r1(f.slot) + '" height="' + r1(f.ph) + '"><title>' + esc(tipFor(c, i)) + '</title></rect>'; });
    out += svgOpen(v, id, height, c.ariaLabel, desc) + f.s + '<g class="marks">' + marks + '</g>' + ends + '<g class="hits">' + hits + '</g></svg>';
  }
  return wrap('chart-line', out, c, 'line', opts);
}

/* ---------- vertical bars ---------- */

/* A bar from the baseline yB to its end yE, the data end rounded (r), the baseline end square. */
function barPath(x, yB, yE, w, r) {
  const h = Math.abs(yE - yB);
  r = Math.max(0, Math.min(r, w / 2, h));
  const X = r1(x), W = r1(x + w), B = r1(yB), E = r1(yE);
  if (yE <= yB) return 'M' + X + ',' + B + 'V' + r1(yE + r) + 'Q' + X + ',' + E + ' ' + r1(x + r) + ',' + E + 'H' + r1(x + w - r) + 'Q' + W + ',' + E + ' ' + W + ',' + r1(yE + r) + 'V' + B + 'Z';
  return 'M' + X + ',' + B + 'V' + r1(yE - r) + 'Q' + X + ',' + E + ' ' + r1(x + r) + ',' + E + 'H' + r1(x + w - r) + 'Q' + W + ',' + E + ' ' + W + ',' + r1(yE - r) + 'V' + B + 'Z';
}

/*
 * bars({ labels, series, stacked = false, format, tipFormat?, axisFormat?, labelFormat?, ariaLabel, height = 240, legend = true })
 * Vertical bars, grouped side by side or stacked (positives up, negatives down). With one series (or stacked) and at
 * most 12 periods, each bar's value (stack total) is printed on its cap when it fits.
 */
function bars(opts = {}) {
  const c = prep(opts, 'Bar chart');
  if (!c.has) return empty(c.ariaLabel, opts.emptyText);
  const stacked = !!opts.stacked && c.series.length > 1;
  const height = Math.max(120, num(opts.height) || 240);
  const n = c.labels.length;
  let lo = 0, hi = 0;
  const pos = [], neg = [];
  for (let i = 0; i < n; i++) {
    let p = 0, q = 0;
    for (const s of c.series) { const v = s.values[i] || 0; if (v >= 0) p += v; else q += v; }
    pos.push(p); neg.push(q);
    if (stacked) { hi = Math.max(hi, p); lo = Math.min(lo, q); } else for (const s of c.series) { const v = s.values[i] || 0; hi = Math.max(hi, v); lo = Math.min(lo, v); }
  }
  const caps = (stacked || c.series.length === 1) && n <= 12;
  const capVal = (i) => (stacked ? pos[i] + neg[i] : c.series[0].values[i]);
  const id = nextId();
  const desc = describe(c);
  let out = '';
  for (const v of VARIANTS) {
    const y = yScale(lo, hi, v.ticks);
    const f = frame(v, { y, labels: c.labels, kind: c.kind, height, axisFormat: c.axisFormat || autoAxis(y), labelFormat: c.labelFormat, top: caps ? 22 : 12, rightMin: 10 });
    const y0 = f.Y(0);
    const k = c.series.length;
    const inner = f.slot * 0.72;
    let groups = '';
    for (let i = 0; i < n; i++) {
      let g = '<rect class="hit" x="' + r1(f.left + f.slot * i) + '" y="' + f.top + '" width="' + r1(f.slot) + '" height="' + r1(f.ph) + '"/>';
      const cx = f.X(i);
      if (stacked) {
        const w = Math.max(1, Math.min(24, inner));
        const gap = w >= 6 ? 2 : 0;
        let up = 0, down = 0;
        const segs = [];
        c.series.forEach((s) => { const val = s.values[i] || 0; if (val > 0) { segs.push([s, up, up + val]); up += val; } else if (val < 0) { segs.push([s, down, down + val]); down += val; } });
        const topUp = segs.filter((sg) => sg[2] > 0).pop(), topDown = segs.filter((sg) => sg[2] < 0).pop();
        for (const sg of segs) {
          const [s, a, b] = sg;
          let ya = f.Y(a), yb = f.Y(b);
          if (a !== 0) ya += b > 0 ? -gap : gap; // the 2px surface gap between stacked segments
          if ((b > 0 && ya - yb <= 0.3) || (b < 0 && yb - ya <= 0.3)) continue;
          const end = sg === topUp || sg === topDown;
          g += '<path class="bar t-' + s.tone + '" d="' + barPath(cx - w / 2, ya, yb, w, end ? 4 : 0) + '"/>';
        }
      } else {
        const gap = k > 1 ? Math.min(2, inner * 0.08) : 0;
        const w = Math.max(0.8, Math.min(24, (inner - gap * (k - 1)) / k));
        const total = w * k + gap * (k - 1);
        c.series.forEach((s, j) => {
          const val = s.values[i];
          if (!val) return;
          g += '<path class="bar t-' + s.tone + '" d="' + barPath(cx - total / 2 + j * (w + gap), y0, f.Y(val), w, 4) + '"/>';
        });
      }
      if (caps && capVal(i) != null) {
        const val = capVal(i), txt = c.format(val);
        if (textW(txt, 13, true) <= f.slot - 4 && val !== 0) {
          const yv = stacked ? (val >= 0 ? f.Y(pos[i]) : f.Y(neg[i])) : f.Y(val);
          g += '<text class="cap" x="' + r1(cx) + '" y="' + r1(val >= 0 ? yv - 6 : yv + 15) + '" text-anchor="middle">' + esc(txt) + '</text>';
        }
      }
      groups += '<g class="grp"><title>' + esc(tipFor(c, i)) + '</title>' + g + '</g>';
    }
    out += svgOpen(v, id, height, c.ariaLabel, desc) + f.s + groups + '</svg>';
  }
  return wrap('chart-bars', out, c, 'box', opts);
}

/* ---------- ranked horizontal bars (HTML) ---------- */

/*
 * hbars({ items: [{ label, value, sub?, tone? }], format, tipFormat?, ariaLabel })
 * Ranked horizontal bars in the order given (sort before calling). One colour for every bar (slot 1); an item labelled
 * "Other…" is grey. The value is printed at the bar end; `sub` is a muted second line under the label.
 */
function hbars(opts = {}) {
  const items = (Array.isArray(opts.items) ? opts.items : []).filter((it) => it && num(it.value) != null);
  const ariaLabel = String(opts.ariaLabel || 'Bar chart');
  if (!items.length) return empty(ariaLabel, opts.emptyText);
  const format = typeof opts.format === 'function' ? opts.format : compact;
  const tip = typeof opts.tipFormat === 'function' ? opts.tipFormat : typeof opts.format === 'function' ? opts.format : full;
  const vals = items.map((it) => num(it.value));
  const lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
  const span = hi - lo || 1;
  const z = -lo / span;
  const txt = vals.map((v) => format(v));
  const vw = Math.max(...txt.map((t) => t.length));
  const rows = items.map((it, i) => {
    const v = vals[i];
    const tone = it.tone != null && TONES.includes(String(it.tone)) ? String(it.tone) : /^other\b/i.test(String(it.label || '')) ? 'other' : '1';
    const w = Math.abs(v) / span;
    const l = v < 0 ? z - w : z;
    const x = v < 0 ? z : z + w;
    const title = String(it.label == null ? '' : it.label) + ': ' + tip(v) + (it.sub != null && it.sub !== '' ? ' (' + it.sub + ')' : '');
    return '<li class="hb-row t-' + tone + '" title="' + esc(title) + '"><span class="hb-name"><span class="hb-label">' + esc(it.label) + '</span>' +
      (it.sub != null && it.sub !== '' ? '<span class="hb-sub">' + esc(it.sub) + '</span>' : '') + '</span>' +
      '<span class="hb-track">' + (w > 0 ? '<span class="hb-bar' + (v < 0 ? ' neg' : '') + '" style="--l:' + +l.toFixed(4) + ';--w:' + +w.toFixed(4) + '"></span>' : '') +
      '<span class="hb-val" style="--x:' + +x.toFixed(4) + '">' + esc(txt[i]) + '</span></span></li>';
  }).join('');
  return '<figure class="chart chart-hbars" role="group" aria-label="' + esc(ariaLabel) + '"><ol class="hb' + (lo < 0 ? ' hb-neg' : '') + '" style="--vw:calc(' + vw + 'ch * .85 + 12px);--z:' + +z.toFixed(4) + '">' + rows + '</ol></figure>';
}

/* ---------- share: one 100 % bar + legend (HTML) ---------- */

/*
 * share({ items: [{ label, value, tone? }], format, tipFormat?, ariaLabel })
 * Part-to-whole as one tall segmented bar. Keep the item order fixed (e.g. Windows, macOS, Linux, Other) so colours
 * stay with the entity. More than 6 non-zero items: the smallest beyond the first 5 fold into "Other". Negative values
 * count as 0. Shares >= 15 % print inside their block; the legend gives the others' percentages.
 */
function share(opts = {}) {
  const ariaLabel = String(opts.ariaLabel || 'Share');
  const format = typeof opts.format === 'function' ? opts.format : compact;
  const tip = typeof opts.tipFormat === 'function' ? opts.tipFormat : typeof opts.format === 'function' ? opts.format : full;
  let items = (Array.isArray(opts.items) ? opts.items : []).filter((it) => it && num(it.value) != null).map((it) => ({ label: String(it.label == null ? '' : it.label), value: num(it.value), tone: it.tone }));
  const total = items.reduce((a, it) => a + Math.max(0, it.value), 0);
  if (!items.length || !(total > 0)) return empty(ariaLabel, opts.emptyText);
  const nonzero = items.filter((it) => it.value > 0);
  if (nonzero.length > 6) {
    const keep = new Set(nonzero.filter((it) => !/^other\b/i.test(it.label)).sort((a, b) => b.value - a.value).slice(0, 5));
    const rest = items.filter((it) => !keep.has(it) && it.value > 0);
    items = items.filter((it) => keep.has(it)).concat([{ label: 'Other', value: rest.reduce((a, it) => a + it.value, 0), tone: 'other' }]);
  }
  const t = tones(items);
  const pct = (v) => (Math.max(0, v) / total) * 100;
  const pctTxt = (p) => (p > 0 && p < 0.1 ? '<0.1%' : +p.toFixed(1) + '%');
  const segs = items.map((it, i) => {
    const p = pct(it.value);
    if (p <= 0) return '';
    const inside = p >= 15;
    return '<span class="sh-seg t-' + t[i] + '" style="--f:' + +p.toFixed(3) + '" title="' + esc(it.label + ': ' + tip(it.value) + ' (' + pctTxt(p) + ')') + '">' + (inside ? '<span class="sh-pct">' + Math.round(p) + '%</span>' : '') + '</span>';
  }).join('');
  const aria = ariaLabel + ': ' + items.map((it) => it.label + ' ' + pctTxt(pct(it.value)) + ' (' + tip(it.value) + ')').join(', ');
  const leg = '<ul class="chart-legend sh-legend">' + items.map((it, i) => {
    const p = pct(it.value);
    return '<li><i class="key key-box t-' + t[i] + '" aria-hidden="true"></i><span>' + esc(it.label) + '</span> <b>' + esc(format(it.value)) + '</b>' + (p < 15 ? ' <span class="lg-pct">' + esc(pctTxt(p)) + '</span>' : '') + '</li>';
  }).join('') + '</ul>';
  return '<figure class="chart chart-share" role="group" aria-label="' + esc(ariaLabel) + '"><div class="sh-bar" role="img" aria-label="' + esc(aria) + '">' + segs + '</div>' + leg + '</figure>';
}

/* ---------- sparkline ---------- */

/*
 * spark({ values, ariaLabel, tone?, format? }) - a tiny trend line for KPI tiles (fills its box: 100 % wide, 32 px tall).
 * The line is muted ink; the latest point is a dot in the accent (or `tone`, e.g. 'refund').
 */
function spark(opts = {}) {
  const vals = (Array.isArray(opts.values) ? opts.values : []).map(num);
  const ariaLabel = String(opts.ariaLabel || 'Trend');
  const format = typeof opts.format === 'function' ? opts.format : compact;
  const pts = vals.map((v, i) => [v, i]).filter((p) => p[0] != null);
  if (!pts.length) return '<span class="chart-spark chart-spark-empty" role="img" aria-label="' + esc(ariaLabel + ': no data') + '"></span>';
  const tone = opts.tone != null && TONES.includes(String(opts.tone)) ? String(opts.tone) : '1';
  const lo = Math.min(...pts.map((p) => p[0])), hi = Math.max(...pts.map((p) => p[0]));
  const n = vals.length;
  const X = (i) => r1(n === 1 ? 50 : 2 + (96 * i) / (n - 1));
  const Y = (v) => r1(hi === lo ? (hi === 0 ? 29 : 16) : 29 - (26 * (v - lo)) / (hi - lo));
  const segs = [];
  let cur = [];
  vals.forEach((v, i) => { if (v == null) { if (cur.length) segs.push(cur); cur = []; } else cur.push(X(i) + ',' + Y(v)); });
  if (cur.length) segs.push(cur);
  const d = segs.filter((s) => s.length > 1).map((s) => 'M' + s.join('L')).join('');
  const last = pts[pts.length - 1];
  const label = ariaLabel + ': latest ' + format(last[0]) + (pts.length > 1 ? ', range ' + format(lo) + ' to ' + format(hi) : '');
  return '<svg class="chart-spark" viewBox="0 0 100 32" preserveAspectRatio="none" role="img" aria-label="' + esc(label) + '"><title>' + esc(label) + '</title>' +
    (d ? '<path class="sp-ln" d="' + d + '"/>' : '') +
    '<line class="sp-ring" x1="' + X(last[1]) + '" y1="' + Y(last[0]) + '" x2="' + X(last[1]) + '" y2="' + Y(last[0]) + '"/>' +
    '<line class="sp-dot t-' + tone + '" x1="' + X(last[1]) + '" y1="' + Y(last[0]) + '" x2="' + X(last[1]) + '" y2="' + Y(last[0]) + '"/></svg>';
}

/* ---------- styles ---------- */

/*
 * Colour tokens (override on :root or any ancestor): --chart-1..--chart-5 (series slots), --chart-refund, --chart-other,
 * --chart-surface (mark rings and gaps), --chart-ink, --chart-ink-soft, --chart-grid, --chart-axis, --chart-hover,
 * --chart-spark. Defaults are the app's light theme; slots 1-5 and refund were checked for colour-blind separation
 * and >= 3:1 contrast on the surface #F9F5EF.
 */
const CSS = `
.chart { container: chart / inline-size; margin: 0; min-width: 0; color: var(--chart-ink, var(--ink, #2B1E17)); font-family: var(--body, system-ui, sans-serif); }
:is(.chart, .chart-spark) .t-1 { --c: var(--chart-1, #BB6C38); }
:is(.chart, .chart-spark) .t-2 { --c: var(--chart-2, #229C9D); }
:is(.chart, .chart-spark) .t-3 { --c: var(--chart-3, #8D4E9F); }
:is(.chart, .chart-spark) .t-4 { --c: var(--chart-4, #B7852A); }
:is(.chart, .chart-spark) .t-5 { --c: var(--chart-5, #6789C6); }
:is(.chart, .chart-spark) .t-refund { --c: var(--chart-refund, #9E2E20); }
:is(.chart, .chart-spark) .t-other { --c: var(--chart-other, #9C8E80); }
:is(.chart, .chart-spark) .t-muted { --c: var(--chart-ink-soft, var(--ink-soft, #66544A)); }

.chart .cv { display: none; width: 100%; height: auto; overflow: visible; font-variant-numeric: tabular-nums; }
.chart .cv-m { display: block; }
@container chart (max-width: 359.98px) { .chart .cv-m { display: none; } .chart .cv-xs { display: block; } }
@container chart (min-width: 360px) and (max-width: 519.98px) { .chart .cv-m { display: none; } .chart .cv-s { display: block; } }
@container chart (min-width: 760px) and (max-width: 999.98px) { .chart .cv-m { display: none; } .chart .cv-l { display: block; } }
@container chart (min-width: 1000px) { .chart .cv-m { display: none; } .chart .cv-x { display: block; } }

.chart .grid { stroke: var(--chart-grid, var(--rule, #E6DACB)); stroke-width: 1; vector-effect: non-scaling-stroke; shape-rendering: crispEdges; }
.chart .base { stroke: var(--chart-axis, var(--line, #D9CBBB)); stroke-width: 1; vector-effect: non-scaling-stroke; shape-rendering: crispEdges; }
.chart .ytick, .chart .xtick { fill: var(--chart-ink-soft, var(--ink-soft, #66544A)); font-size: 12.5px; }
.chart .end, .chart .cap { fill: var(--chart-ink, var(--ink, #2B1E17)); font-size: 13px; font-weight: 600; }
.chart .ln { fill: none; stroke: var(--c); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; vector-effect: non-scaling-stroke; }
.chart .ar { fill: var(--c); fill-opacity: .1; stroke: none; }
.chart .pt { fill: var(--c); }
.chart .dot { fill: var(--c); stroke: var(--chart-surface, var(--surface, #F9F5EF)); stroke-width: 2; }
.chart .bar { fill: var(--c); }
.chart .hit { fill: transparent; }
.chart .hits .hit:hover, .chart .grp:hover .hit { fill: var(--chart-hover, rgba(43, 30, 23, .07)); }
.chart .grp:hover .bar { opacity: .85; }

.chart-legend { list-style: none; display: flex; flex-wrap: wrap; gap: 4px 16px; margin: 8px 0 0; padding: 0; font-size: var(--t-small, .875rem); color: var(--chart-ink, var(--ink, #2B1E17)); }
.chart-legend li { display: inline-flex; align-items: center; gap: 6px; }
.chart-legend .key { display: inline-block; flex: none; background: var(--c); }
.chart-legend .key-box { width: 10px; height: 10px; border-radius: 3px; }
.chart-legend .key-line { width: 16px; height: 2px; border-radius: 1px; }
.chart-legend b { font-weight: 600; }
.chart-legend .lg-pct { color: var(--chart-ink-soft, var(--ink-soft, #66544A)); }

.chart-empty { display: flex; align-items: center; justify-content: center; min-height: 120px; border: 1px dashed var(--chart-axis, var(--line, #D9CBBB)); border-radius: var(--r-md, 10px); }
.chart-empty p { margin: 0; color: var(--chart-ink-soft, var(--ink-soft, #66544A)); font-size: var(--t-small, .875rem); }

.chart-hbars .hb { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
.chart-hbars .hb-row { display: grid; grid-template-columns: minmax(6rem, 32%) minmax(0, 1fr); align-items: center; gap: 2px 12px; padding: 3px 4px; border-radius: 6px; }
.chart-hbars .hb-row:hover { background: var(--chart-hover, rgba(43, 30, 23, .07)); }
.chart-hbars .hb-name { display: flex; flex-direction: column; min-width: 0; line-height: 1.3; }
.chart-hbars .hb-label { font-size: var(--t-small, .875rem); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chart-hbars .hb-sub { font-size: .75rem; color: var(--chart-ink-soft, var(--ink-soft, #66544A)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chart-hbars .hb-track { position: relative; height: 22px; }
.chart-hbars .hb-bar { position: absolute; top: 4px; height: 14px; left: calc(var(--l) * (100% - var(--vw))); width: calc(var(--w) * (100% - var(--vw))); min-width: 2px; background: var(--c); border-radius: 0 4px 4px 0; }
.chart-hbars .hb-bar.neg { border-radius: 4px 0 0 4px; }
.chart-hbars .hb-val { position: absolute; top: 0; left: calc(var(--x) * (100% - var(--vw)) + 6px); line-height: 22px; font-size: .8125rem; font-weight: 600; white-space: nowrap; font-variant-numeric: tabular-nums; }
.chart-hbars .hb-neg .hb-track::before { content: ""; position: absolute; top: 0; bottom: 0; left: calc(var(--z) * (100% - var(--vw))); border-left: 1px solid var(--chart-axis, var(--line, #D9CBBB)); }
@container chart (max-width: 419.98px) { .chart-hbars .hb-row { grid-template-columns: minmax(0, 1fr); } .chart-hbars .hb-name { flex-direction: row; align-items: baseline; gap: 8px; } }

.chart-share .sh-bar { display: flex; gap: 2px; height: 28px; }
.chart-share .sh-seg { flex: var(--f) 1 0; min-width: 3px; display: flex; align-items: center; padding: 0 6px; background: var(--c); border-radius: 4px; color: #fff; font-size: .75rem; font-weight: 700; white-space: nowrap; }
.chart-share .sh-seg:hover { opacity: .85; }
.chart-share .sh-legend { margin-top: 10px; }

.chart-spark { display: block; width: 100%; height: 32px; overflow: visible; }
.chart-spark-empty { height: 32px; }
.chart-spark .sp-ln { fill: none; stroke: var(--chart-spark, var(--chart-ink-soft, var(--ink-soft, #66544A))); stroke-width: 1.5; stroke-linejoin: round; stroke-linecap: round; vector-effect: non-scaling-stroke; opacity: .75; }
.chart-spark .sp-ring { stroke: var(--chart-surface, var(--surface, #F9F5EF)); stroke-width: 10; stroke-linecap: round; vector-effect: non-scaling-stroke; }
.chart-spark .sp-dot { stroke: var(--c); stroke-width: 7; stroke-linecap: round; vector-effect: non-scaling-stroke; }
@media (forced-colors: active) { .chart .ln, .chart-spark .sp-ln { stroke: CanvasText; } .chart .bar, .chart-hbars .hb-bar, .chart-share .sh-seg { forced-color-adjust: none; } }
`;

module.exports = { line, bars, hbars, share, spark, legend, empty, compact, full, CSS };
