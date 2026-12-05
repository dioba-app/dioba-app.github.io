// Checks what dioba-update-site publishes to the web root: every file the pages link to is published, and no source
// code, data or notes are. Also checks the nginx rules don't block a published file. Run: node tests/site_publish.test.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const script = fs.readFileSync(path.join(root, 'server', 'dioba-update-site'), 'utf8');
const nginx = fs.readFileSync(path.join(root, 'server', 'dioba-api.nginx.conf'), 'utf8');
const tracked = execSync('git ls-files', { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean)
  .concat(fs.existsSync(path.join(root, '.well-known', 'security.txt')) ? ['.well-known/security.txt'] : []);
const files = [...new Set(tracked)];

// rsync --include patterns from the script, as rsync reads them (anchored at the top with a leading "/")
const vars = Object.fromEntries([...script.matchAll(/^([A-Z_]+)=([^\s#]+)/gm)].map((m) => [m[1], m[2]]));
const includes = [...script.matchAll(/--include=(['"])([^'"]+)\1/g)].map((m) => m[2].replace(/\$([A-Z_]+)/g, (_, v) => vars[v] || ''));
assert.ok(/--exclude='\*'/.test(script), 'the script must end with --exclude=\'*\' (an allowlist)');
const published = new Set(files.filter((f) => includes.some((p) => {
  const pat = p.replace(/^\//, '');
  if (pat.endsWith('/***')) return f.startsWith(pat.slice(0, -3));
  if (pat.endsWith('/')) return false;                       // a folder on its own publishes nothing
  if (pat.includes('*')) return !f.includes('/') && new RegExp('^' + pat.replace(/\./g, '\\.').replace(/\*/g, '[^/]*') + '$').test(f);
  return f === pat;
})));

const tests = [];
const test = (n, fn) => tests.push([n, fn]);

test('nothing private is published', () => {
  for (const f of published) {
    assert.ok(!/^(app|server|sync|tests|_video)\//.test(f), 'published: ' + f);
    assert.ok(!/\.(md|sh|py|json|db)$/.test(f), 'published: ' + f);
    assert.ok(!/(^|\/)\./.test(f) || f === '.well-known/security.txt', 'published dotfile: ' + f);
  }
  for (const page of ['index.html', '404.html', 'calculator/index.html', 'calculator/csv.js', 'assets/tokens.css', 'robots.txt', 'site.webmanifest', '.well-known/security.txt']) {
    assert.ok(published.has(page), 'not published: ' + page);
  }
});

test('every local file the pages load or link to is published', () => {
  const missing = [];
  const dynamic = /^\/(studio|api|admin|stats|signup)(\/|$)/;
  for (const f of published) {
    if (!/\.(html|css|js|webmanifest)$/.test(f)) continue;
    const text = fs.readFileSync(path.join(root, f), 'utf8');
    const refs = [...text.matchAll(/(?:href|src)="([^"]+)"|url\(['"]?([^'")]+)['"]?\)|(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)].map((m) => m[1] || m[2] || m[3]);
    for (let ref of refs) {
      ref = ref.replace(/^https:\/\/dioba\.app/, '');
      if (/^(#|mailto:|tel:|data:|https?:|\/\/|javascript:)/.test(ref) || dynamic.test(ref) || ref.includes('${') || ref.includes("'+")) continue;
      let p = ref.split(/[?#]/)[0];
      p = (p.startsWith('/') ? path.posix.normalize(p) : path.posix.join('/', path.posix.dirname(f), p)).slice(1);
      if (p === '' || p.endsWith('/')) p += 'index.html';
      if (!published.has(p) && !published.has(p + '.html')) missing.push(f + ' -> ' + ref);
    }
  }
  assert.deepStrictEqual(missing, []);
});

test('the nginx rules block none of the published files', () => {
  const rules = [...nginx.matchAll(/location ~(\*?) (\S+) \{\s*return 404;/g)].map((m) => new RegExp(m[2], m[1] ? 'i' : ''));
  assert.ok(rules.length >= 3, 'found the 404 rules');
  for (const f of published) for (const r of rules) assert.ok(!r.test('/' + f), r + ' blocks /' + f);
  for (const bad of ['/app/server.js', '/server/dioba_api.py', '/.git/HEAD', '/.env', '/tests/x', '/sync/src/Engine.js', '/README.md', '/install.sh', '/dioba.db', '/x.bak', '/package.json']) {
    assert.ok(rules.some((r) => r.test(bad)), 'not blocked: ' + bad);
  }
  for (const ok of ['/api/signup', '/admin/export.csv', '/studio/games/1/import', '/.well-known/security.txt', '/site.webmanifest', '/sync.html']) {
    assert.ok(!rules.some((r) => r.test(ok)), 'blocked by mistake: ' + ok);
  }
});

test("published pages run no inline code, so the CSP can be script-src 'self'", () => {
  const csp = (fs.readFileSync(path.join(root, 'server', 'dioba-headers.nginx.conf'), 'utf8').match(/Content-Security-Policy "([^"]+)"/) || [])[1] || '';
  assert.match(csp, /script-src 'self';/);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe-(inline|eval)/);
  const bad = [];
  for (const f of published) {
    if (!f.endsWith('.html')) continue;
    const html = fs.readFileSync(path.join(root, f), 'utf8');
    for (const m of html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/g)) {
      if (!/src=|application\/ld\+json/.test(m[1] || '') && m[2].trim()) bad.push(f + ': inline <script>');
    }
    if (/<[^>]+\son[a-z]+\s*=/i.test(html)) bad.push(f + ': on...= attribute');
    if (/href\s*=\s*["']javascript:/i.test(html)) bad.push(f + ': javascript: link');
  }
  assert.deepStrictEqual(bad, []);
});

test('search: the sitemap lists exactly the indexable pages; robots.txt, llms.txt and IndexNow fit together', () => {
  const sitemap = fs.readFileSync(path.join(root, 'sitemap.xml'), 'utf8');
  const locs = [...sitemap.matchAll(/<loc>https:\/\/dioba\.app\/([^<]*)<\/loc>/g)].map((m) => m[1] || '');
  const fileOf = (loc) => loc === '' ? 'index.html' : loc.endsWith('/') ? loc + 'index.html' : loc;
  const indexable = [...published].filter((f) => f.endsWith('.html')).filter((f) => {
    const html = fs.readFileSync(path.join(root, f), 'utf8');
    return !/name="robots" content="[^"]*noindex/.test(html);
  });
  assert.deepStrictEqual(locs.map(fileOf).sort(), indexable.sort(), 'sitemap vs indexable pages');
  for (const loc of locs) {
    const html = fs.readFileSync(path.join(root, fileOf(loc)), 'utf8');
    assert.ok(html.includes('rel="canonical" href="https://dioba.app/' + loc + '"'), fileOf(loc) + ': canonical should be its sitemap address');
    assert.match(html, /<meta name="description" content="[^"]{70,170}"/, fileOf(loc) + ': description should be 70-170 characters');
  }
  for (const m of sitemap.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)) assert.match(m[1], /^\d{4}-\d{2}-\d{2}$/);
  const robots = fs.readFileSync(path.join(root, 'robots.txt'), 'utf8');
  assert.match(robots, /^Sitemap: https:\/\/dioba\.app\/sitemap\.xml$/m);
  assert.match(robots, /^Allow: \/$/m);
  for (const loc of locs) assert.ok(!robots.split('\n').some((l) => /^Disallow: /.test(l) && ('/' + loc).startsWith(l.slice(10).trim())), 'robots.txt blocks /' + loc);
  const llms = fs.readFileSync(path.join(root, 'llms.txt'), 'utf8');
  assert.match(llms, /^# Dioba\n\n> /);
  for (const m of llms.matchAll(/\]\(https:\/\/dioba\.app\/([^)]*)\)/g)) assert.ok(locs.includes(m[1]), 'llms.txt links to a page not in the sitemap: ' + m[1]);
  const key = (script.match(/INDEXNOW_KEY=([0-9a-f]{32})/) || [])[1];
  assert.ok(key && published.has(key + '.txt'), 'the IndexNow key file is published');
  assert.strictEqual(fs.readFileSync(path.join(root, key + '.txt'), 'utf8').trim(), key);
});

let failed = 0;
for (const [n, fn] of tests) {
  try { fn(); console.log('ok   ' + n); } catch (e) { failed++; console.log('FAIL ' + n + '\n     ' + (e.message || e).split('\n').slice(0, 12).join('\n     ')); }
}
console.log('site publish tests: ' + (tests.length - failed) + ' of ' + tests.length + ' passed (' + published.size + ' files published)');
process.exit(failed ? 1 : 0);
