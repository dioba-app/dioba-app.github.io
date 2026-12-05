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

// Branded error pages: each exists, isn't indexed, works from any address (absolute paths), and nginx uses it
const conf = fs.readFileSync(path.join(site, 'server', 'dioba-api.nginx.conf'), 'utf8');
for (const [codes, file] of [['404', '404.html'], ['403 405', '403.html'], ['413', '413.html'], ['429 500 502 503 504', '50x.html']]) {
  const s = fs.readFileSync(path.join(site, file), 'utf8');
  assert.match(s, /<meta name="robots" content="noindex">/, file + ' should not be indexed');
  assert.match(s, /href="\/assets\/tokens\.css"/, file + ' must load its styles from an absolute path');
  assert.ok(!/(href|src)="(?!\/|https?:|mailto:|#|")/.test(s), file + ' has a relative link, which breaks when shown at another address');
  assert.ok(conf.includes('error_page ' + codes + ' /' + file + ';'), 'nginx should show ' + file + ' for ' + codes);
}
assert.match(conf, /error_page 413 \/413\.html;[\s\S]*error_page 429 500 502 503 504 \/50x\.html;/);
console.log('site error pages: 404, 403, 413 and 50x are branded and wired into nginx');
console.log('site links tests: ' + files.length + ' files checked, ' + forms + ' forms, all send to dioba.app\'s own API');
