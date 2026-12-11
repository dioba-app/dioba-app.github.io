// Statement and "paid" emails invite the collaborator to split their own game's revenue with the free calculator.
// Run: node tests/app_statement_link.test.js
'use strict';
const assert = require('node:assert');
const emails = require('../app/lib/emails.js');
const studio = { name: 'Moonbit' }, member = { name: 'Ana' };
const s = { currency: 'EUR', total: 52000, revenue: 520000, share: 52000, sharePct: 10, starts: 'first', paidSoFar: 222000, flat: 0, recouped: 0, cap: null };
const st = emails.statement({ studio, member, game: 'Hollow Pines', month: '2026-08', s, link: 'https://dioba.app/s/x', changed: false });
const pd = emails.paid({ studio, member, game: 'Hollow Pines', month: '2026-08', total: 52000, currency: 'EUR', date: '2026-09-05', method: 'bank', link: 'https://dioba.app/s/x' });
for (const [name, m] of [['statement', st], ['paid', pd]]) {
  assert.match(m.html, /href="https:\/\/dioba\.app\/calculator\/"/, name + ' html links to the calculator');
  assert.match(m.text, /https:\/\/dioba\.app\/calculator\//, name + ' text links to the calculator');
}
console.log('statement link tests: 4 of 4 passed');
