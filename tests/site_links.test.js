// Checks the website's pages: every form sends to dioba.app's own API, and nothing links to Google Forms.
// Run: node tests/site_links.test.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const site = path.join(__dirname, '..');
const skip = new Set(['node_modules', '.git', 'tests', 'sync', 'server', 'app', 'vendor']);
const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skip.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(html|js)$/.test(e.name)) files.push(p);
  }
})(site);

let forms = 0;
for (const f of files) {
  const s = fs.readFileSync(f, 'utf8');
  const rel = path.relative(site, f);
  assert.ok(!/docs\.google\.com\/forms|forms\.gle|google\.com\/forms/i.test(s), rel + ' links to Google Forms');
  for (const m of s.matchAll(/<form\b[^>]*>/gi)) {
    forms++;
    const action = (m[0].match(/action="([^"]*)"/) || [])[1];
    assert.ok(action && action.startsWith('/api/'), rel + ': a form sends somewhere other than dioba.app\'s API: ' + (action || '(no action)'));
    assert.ok(/method="post"/i.test(m[0]), rel + ': a form doesn\'t use POST');
  }
}
assert.ok(forms >= 2, 'expected the sheet and reserve forms, found ' + forms);
console.log('site links tests: ' + files.length + ' files checked, ' + forms + ' forms, all send to dioba.app\'s own API');
