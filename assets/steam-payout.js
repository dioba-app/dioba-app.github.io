/* Steam payout calculator (/tools/steam-payout/). A file, not inline code: the site's CSP allows no inline scripts.
 *
 * Follows Steamworks' own description of a payment: Net Revenue = Gross Revenue (VAT and sales tax included) less
 * Applicable Adjustments (taxes, returns, chargebacks); Net Revenue x revenue share = payment, less any withholding tax
 * (https://partner.steamgames.com/doc/finance/taxfaq). Valve's cut is 30% of a game's lifetime revenue up to $10M,
 * 25% from $10M to $50M and 20% above $50M, counted from 1 October 2018. Withholding (if any) applies to the part
 * earned on US sales. Refunds and VAT are entered as a % of gross, as in GameDiscoverCo's worked example. */
(function () {
  'use strict';
  var TIERS = [[10e6, 0.30], [50e6, 0.25], [Infinity, 0.20]];

  function clampPct(x) { x = Number(x) || 0; return Math.min(100, Math.max(0, x)); }

  /** Valve's cut on net revenue that takes a game's lifetime net from `before` to `before + net`. */
  function steamCut(before, net) {
    var cut = 0, from = before, to = before + net, low = 0;
    for (var i = 0; i < TIERS.length; i++) {
      var hi = TIERS[i][0], part = Math.max(0, Math.min(to, hi) - Math.max(from, low));
      cut += part * TIERS[i][1];
      low = hi;
    }
    return cut;
  }

  function compute(o) {
    var gross = Math.max(0, Number(o.gross) || 0);
    var refunds = gross * clampPct(o.refundPct) / 100;
    var vat = gross * clampPct(o.vatPct) / 100;
    var net = Math.max(0, gross - refunds - vat);
    var cut = steamCut(Math.max(0, Number(o.before) || 0), net);
    var share = net - cut;
    var withholding = share * clampPct(o.usPct) / 100 * clampPct(o.whtPct) / 100;
    var paid = share - withholding;
    return { gross: gross, refunds: refunds, vat: vat, net: net, cut: cut, share: share, withholding: withholding, paid: paid,
             cutRate: net ? cut / net : 0.30 };
  }

  var api = { compute: compute, steamCut: steamCut };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window === 'undefined' || !document.getElementById('sp-form')) return;
  window.SteamPayout = api;

  var $ = function (id) { return document.getElementById(id); };
  var fmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
  var pctFmt = function (x) { return (Math.round(x * 1000) / 10).toLocaleString('en-US') + '%'; };
  var ids = ['gross', 'refundPct', 'vatPct', 'before', 'usPct', 'whtPct'];

  function read() { var o = {}; ids.forEach(function (k) { o[k] = $('sp-' + k).value; }); return o; }

  function render() {
    var r = compute(read()), g = r.gross || 1;
    var rows = [
      ['What players paid (gross)', r.gross, ''],
      ['Refunds and chargebacks', -r.refunds, 'refunds'],
      ['VAT and sales tax', -r.vat, 'vat'],
      ['Net revenue', r.net, 'sub'],
      ['Steam’s cut (' + pctFmt(r.cutRate) + ' of net)', -r.cut, 'steam'],
      ['Your revenue share', r.share, 'sub'],
      ['US withholding tax', -r.withholding, 'wht'],
      ['Paid to you', r.paid, 'total']
    ];
    $('sp-rows').innerHTML = rows.map(function (row) {
      var cls = row[2] === 'sub' ? ' class="sub"' : row[2] === 'total' ? ' class="total"' : '';
      var kind = row[2] === 'total' ? 'you' : row[2];
      var dot = /refunds|vat|steam|wht|you/.test(kind) ? '<span class="dot dot-' + kind + '" aria-hidden="true"></span>' : '';
      return '<tr' + cls + '><td>' + dot + row[0] + '</td><td class="num">' + (row[1] < 0 ? '−' : '') + fmt.format(Math.abs(row[1])) +
        '</td><td class="num pct">' + pctFmt(Math.abs(row[1]) / g) + '</td></tr>';
    }).join('');
    $('sp-paid').textContent = fmt.format(r.paid);
    $('sp-paid-pct').textContent = pctFmt(r.paid / g) + ' of what players paid';
    var segs = [['you', r.paid], ['steam', r.cut], ['vat', r.vat], ['refunds', r.refunds], ['wht', r.withholding]];
    $('sp-bar').innerHTML = segs.map(function (s) {
      return s[1] > 0 ? '<span class="seg seg-' + s[0] + '" style="flex-grow:' + (s[1] / g).toFixed(5) + '"></span>' : '';
    }).join('');
    $('sp-wht-hint').hidden = !(Number($('sp-whtPct').value) > 0 && !(Number($('sp-usPct').value) > 0));
  }

  ids.forEach(function (k) { $('sp-' + k).addEventListener('input', render); });
  render();
})();
