// Checks the blog: every post in blog-src/posts/ keeps the rules in tools/blog.py (front matter, length, at least
// 3 sources from 2 sites, short quotes, no raw HTML) and blog/, sitemap.xml and llms.txt match a fresh build.
// Run: node tests/blog.test.js
'use strict';
const { execFileSync } = require('node:child_process');
const path = require('node:path');
try {
  process.stdout.write(execFileSync('python3', [path.join(__dirname, '..', 'tools', 'blog.py'), 'check'], { encoding: 'utf8' }));
} catch (e) {
  process.stderr.write((e.stderr || e.stdout || String(e)).toString());
  process.exit(1);
}
