// The Steam payout calculator's maths (assets/steam-payout.js). Run: node tests/steam_payout.test.js
'use strict';
const assert = require('node:assert');
const { compute, steamCut } = require('../assets/steam-payout.js');
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.005, a + ' != ' + b);
let n = 0; const t = (name, fn) => { fn(); n++; };

t('GameDiscoverCo worked example: $1M gross, 9% refunds, 8.5% VAT, 30% cut -> $577,500', () => {
  const r = compute({ gross: 1e6, refundPct: 9, vatPct: 8.5, before: 0, usPct: 0, whtPct: 0 });
  near(r.net, 825000); near(r.cut, 247500); near(r.paid, 577500);
});
t('tiers: 30% to $10M, 25% to $50M, 20% beyond, only on the part past each threshold', () => {
  near(steamCut(9.9e6, 200000), 100000 * 0.30 + 100000 * 0.25);
  near(steamCut(49e6, 2e6), 1e6 * 0.25 + 1e6 * 0.20);
  near(steamCut(0, 60e6), 10e6 * 0.30 + 40e6 * 0.25 + 10e6 * 0.20);
  near(steamCut(60e6, 1000), 200);
});
t('withholding applies only to the US part of your share', () => {
  const r = compute({ gross: 10000, refundPct: 0, vatPct: 0, before: 0, usPct: 40, whtPct: 30 });
  near(r.share, 7000); near(r.withholding, 7000 * 0.4 * 0.3); near(r.paid, 7000 - 840);
});
t('bad input never gives negative or NaN amounts', () => {
  const r = compute({ gross: 'abc', refundPct: 150, vatPct: -5, before: -1, usPct: 200, whtPct: 50 });
  for (const k of ['gross', 'refunds', 'vat', 'net', 'cut', 'share', 'withholding', 'paid']) assert.ok(Number.isFinite(r[k]) && r[k] >= 0, k);
  const r2 = compute({ gross: 100, refundPct: 80, vatPct: 50 });
  assert.strictEqual(r2.net, 0); assert.strictEqual(r2.paid, 0);
});
console.log('steam payout tests: ' + n + ' of 4 passed');
