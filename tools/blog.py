#!/usr/bin/env python3
"""Dioba blog: builds dioba.app/blog/ from the Markdown posts in blog-src/posts/.

  python3 tools/blog.py new <slug>   start a post from the template
  python3 tools/blog.py build        write blog/, blog/feed.xml and the blog parts of sitemap.xml and llms.txt
  python3 tools/blog.py check        refuse posts that break the rules below, or a build that is out of date

A post is blog-src/posts/<slug>.md: a front matter block, then the body in a small Markdown subset
(## and ### headings, paragraphs, - and 1. lists, > quotes, **bold**, *italic*, [links](https://...)),
plus one optional facts box:

    :::numbers
    1 month | to build most of the game
    10 million | copies sold by August 2025
    :::

Add "kind: guide" for an evergreen explainer that isn't about one game (then "game" can be left out).

The body must end with a "## Sources" list of links: at least 3 links from at least 2 different sites.
Only the standard library is used, so this runs anywhere Python 3.9+ does.
"""
import datetime as dt
import html
import os
import re
import sys
from urllib.parse import urlparse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'blog-src', 'posts')
OUT = os.path.join(ROOT, 'blog')
SITE = 'https://dioba.app'
REQUIRED = ('title', 'description', 'date', 'slug', 'game')
MAX_QUOTE_WORDS = 14          # quotes from other people stay under 15 words (copyright)

TEMPLATE = """---
title: {title}
description: One or two plain sentences, 70 to 160 characters, saying what the reader learns.
date: {date}
slug: {slug}
game: Name of the game
---

Open with the most surprising true fact, in one or two sentences.

## How it started

## The numbers

:::numbers
value | what it counts, with its date
:::

## What other teams can take from it

## Sources

- [Outlet: headline](https://example.com/article)
"""


# ---------- reading posts ----------

def parse(path):
    text = open(path, encoding='utf-8').read().replace('\r\n', '\n')
    m = re.match(r'---\n(.*?)\n---\n(.*)\Z', text, re.S)
    if not m:
        raise ValueError(os.path.basename(path) + ': no front matter block between --- lines')
    meta = {}
    for line in m.group(1).split('\n'):
        if line.strip():
            k, _, v = line.partition(':')
            meta[k.strip()] = v.strip()
    meta['body'] = m.group(2).strip() + '\n'
    meta['file'] = os.path.basename(path)
    return meta


def load_posts():
    if not os.path.isdir(SRC):
        return []
    posts = [parse(os.path.join(SRC, f)) for f in sorted(os.listdir(SRC)) if f.endswith('.md')]
    posts.sort(key=lambda p: (p.get('date', ''), p.get('slug', '')), reverse=True)
    return posts


# ---------- Markdown subset ----------

def inline(s):
    out, i = [], 0
    for m in re.finditer(r'\[([^\]]+)\]\((https?://[^)\s]+|/[^)\s]*)\)', s):
        out.append(fmt(s[i:m.start()]))
        href = m.group(2)
        out.append('<a href="%s">%s</a>' % (html.escape(href, quote=True), fmt(m.group(1))))
        i = m.end()
    out.append(fmt(s[i:]))
    return ''.join(out)


def fmt(s):
    s = html.escape(s, quote=False)
    s = re.sub(r'\*\*(.+?)\*\*', r'<strong>\1</strong>', s)
    s = re.sub(r'(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])', r'<em>\1</em>', s)
    return s


def markdown(body):
    lines, out, i = body.split('\n'), [], 0
    def para(buf):
        if buf:
            out.append('<p>%s</p>' % inline(' '.join(x.strip() for x in buf)))
    buf = []
    while i < len(lines):
        line = lines[i]
        if not line.strip():
            para(buf); buf = []; i += 1; continue
        if line.strip() == ':::numbers':
            para(buf); buf = []; rows = []; i += 1
            while i < len(lines) and lines[i].strip() != ':::':
                if lines[i].strip():
                    v, _, label = lines[i].partition('|')
                    rows.append('<div><dt>%s</dt><dd>%s</dd></div>' % (inline(v.strip()), inline(label.strip())))
                i += 1
            out.append('<dl class="numbers">%s</dl>' % ''.join(rows)); i += 1; continue
        m = re.match(r'(#{2,3}) (.+)', line)
        if m:
            para(buf); buf = []
            tag = 'h2' if len(m.group(1)) == 2 else 'h3'
            ident = re.sub(r'[^a-z0-9]+', '-', m.group(2).lower()).strip('-')
            out.append('<%s id="%s">%s</%s>' % (tag, ident, inline(m.group(2)), tag)); i += 1; continue
        if re.match(r'(- |\d+\. )', line):
            para(buf); buf = []
            ordered = bool(re.match(r'\d+\. ', line)); items = []
            while i < len(lines) and re.match(r'(- |\d+\. )', lines[i]):
                items.append('<li>%s</li>' % inline(re.sub(r'^(- |\d+\. )', '', lines[i]).strip())); i += 1
            out.append('<%s>%s</%s>' % ('ol' if ordered else 'ul', ''.join(items), 'ol' if ordered else 'ul')); continue
        if line.startswith('> '):
            para(buf); buf = []; q = []
            while i < len(lines) and lines[i].startswith('> '):
                q.append(lines[i][2:]); i += 1
            out.append('<blockquote><p>%s</p></blockquote>' % inline(' '.join(q))); continue
        buf.append(line); i += 1
    para(buf)
    return '\n'.join(out)


def words(body):
    text = re.sub(r'\[([^\]]+)\]\([^)]+\)', r'\1', body.split('## Sources')[0])
    return len(re.findall(r"[A-Za-z0-9€$£'’,.%-]+", text))


def nice_date(d):
    d = dt.date.fromisoformat(d)
    return '%d %s %d' % (d.day, d.strftime('%B'), d.year)


# ---------- page parts ----------

E = lambda s: html.escape(s, quote=True)

HEAD = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<link rel="canonical" href="{url}">
<meta name="description" content="{description}">
<meta property="og:type" content="{ogtype}">
<meta property="og:site_name" content="Dioba">
<meta property="og:url" content="{url}">
<meta property="og:title" content="{ogtitle}">
<meta property="og:description" content="{description}">
<meta property="og:image" content="https://dioba.app/assets/og-image.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="alternate" type="application/rss+xml" title="Dioba blog" href="/blog/feed.xml">
<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/assets/favicon-32.png" type="image/png" sizes="32x32">
<link rel="manifest" href="/site.webmanifest">
<meta name="theme-color" content="#EFE7DC">
<link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">
<link rel="stylesheet" href="/assets/tokens.css">
<link rel="stylesheet" href="/assets/blog.css">
<script src="/assets/site.js"></script>
{ld}</head>
<body>
<div class="container">
  <header class="site-header">
    <a class="wordmark" href="/"><img src="/assets/logo.svg" alt="Dioba home" width="318" height="92"></a>
    <nav class="site-nav" aria-label="Main">
      <a class="nav-link" href="/sync.html">Dioba Sync</a>
      <a class="nav-link" href="/#pricing">Pricing</a>
      <a class="nav-link" href="/calculator/">Calculator</a>
      <a class="nav-link" href="/blog/" aria-current="page">Blog</a>
      <a class="btn btn-sm btn-primary" data-link="reserve" href="/reserve.html">Join the beta</a>
    </nav>
  </header>
"""

FOOT = """
  <footer class="site-footer">
    <div class="foot-grid">
      <div>
        <img src="/assets/logo.svg" alt="Dioba" width="318" height="92">
        <p>Revenue-share statements for indie game teams.<br><i>Dioba</i> is Croatian for dividing something into shares.</p>
      </div>
      <nav aria-label="Product">
        <h2>Product</h2>
        <ul><li><a href="/calculator/">Calculator</a></li><li><a href="/tools/steam-payout/">Steam payout calculator</a></li><li><a data-link="download" href="/sheet.html">Google Sheet</a></li><li><a href="/sync.html">Dioba Sync beta</a></li><li><a href="/studio/login">Beta log in</a></li><li><a href="/signup">Sign up</a></li><li><a href="/#pricing">Pricing</a></li></ul>
      </nav>
      <nav aria-label="Company">
        <h2>Company</h2>
        <ul><li><a href="/blog/">Blog</a></li><li><a data-link="email" href="mailto:hello@dioba.app">Contact</a></li><li><a href="/privacy.html">Privacy</a></li><li><a href="/security.html">Security</a></li><li><a href="/terms.html">Terms</a></li><li><a href="/refunds.html">Refunds</a></li></ul>
      </nav>
    </div>
    <div class="legal">
      <p>Dioba is not affiliated with or endorsed by Valve Corporation, the studios or the games written about on this blog. Steam is a trademark of Valve Corporation.</p>
      <p>Posts tell public stories from the sources listed under each one. Dioba calculates from the numbers and contract settings you enter. It is not legal, tax or financial advice.</p>
    </div>
  </footer>
</div>
</body>
</html>
"""

CTA = """
    <aside class="post-cta card" aria-labelledby="cta-h">
      <h2 class="h3" id="cta-h">Sharing a game's revenue with your team?</h2>
      <p>Put the split in writing before launch, then let the numbers do the talking. Dioba's free calculator works out what each person is owed every month, with advances, recoupment and caps, and makes a statement for each of them. No account needed.</p>
      <a class="btn btn-primary" href="/calculator/">Open the free calculator</a>
    </aside>
"""


def jsonld(obj):
    import json
    return '<script type="application/ld+json">%s</script>\n' % json.dumps(obj, ensure_ascii=False).replace('</', '<\\/')


def post_page(p):
    url = '%s/blog/%s/' % (SITE, p['slug'])
    body_md, _, sources_md = p['body'].partition('## Sources')
    minutes = max(1, round(words(p['body']) / 220))
    ld = jsonld({'@context': 'https://schema.org', '@type': 'BlogPosting', 'headline': p['title'],
                 'description': p['description'], 'datePublished': p['date'], 'dateModified': p.get('updated', p['date']),
                 'mainEntityOfPage': url, 'image': SITE + '/assets/og-image.png',
                 'author': {'@type': 'Organization', 'name': 'Dioba', 'url': SITE + '/'},
                 'publisher': {'@type': 'Organization', 'name': 'Dioba', 'logo': {'@type': 'ImageObject', 'url': SITE + '/assets/icon-512.png'}},
                 **({'about': {'@type': 'VideoGame', 'name': p['game']}} if p.get('game') else {})})
    updated = ' · Updated <time datetime="%s">%s</time>' % (p['updated'], nice_date(p['updated'])) if p.get('updated') else ''
    return (HEAD.format(title=E(p['title'] + ' | Dioba blog'), url=url, description=E(p['description']), ogtype='article',
                        ogtitle=E(p['title']), ld=ld)
            + """
  <main class="post">
    <nav class="crumb small" aria-label="Breadcrumb"><a href="/blog/">Blog</a></nav>
    <article>
      <header class="post-head">
        <h1 class="h1">%s</h1>
        <p class="lead">%s</p>
        <p class="post-meta small">%s<time datetime="%s">%s</time>%s · %d min read</p>
      </header>
      <div class="post-body">
%s
      </div>
      <section class="sources" aria-labelledby="sources">
        <h2 id="sources">Sources</h2>
%s
      </section>
    </article>
%s  </main>
""" % (E(p['title']), E(p['description']), 'Guide · ' if p.get('kind') == 'guide' else '', p['date'], nice_date(p['date']), updated, minutes,
       markdown(body_md), markdown(sources_md), CTA)
            + FOOT)


def index_page(posts):
    items = '\n'.join("""      <li class="post-item">
        <a href="/blog/%s/"><h2 class="h3">%s</h2></a>
        <p>%s</p>
        <p class="post-meta small">%s<time datetime="%s">%s</time></p>
      </li>""" % (p['slug'], E(p['title']), E(p['description']), 'Guide · ' if p.get('kind') == 'guide' else '', p['date'], nice_date(p['date'])) for p in posts)
    ld = jsonld({'@context': 'https://schema.org', '@type': 'Blog', 'name': 'Dioba blog', 'url': SITE + '/blog/',
                 'blogPost': [{'@type': 'BlogPosting', 'headline': p['title'], 'url': '%s/blog/%s/' % (SITE, p['slug']),
                               'datePublished': p['date']} for p in posts]})
    return (HEAD.format(title='Indie game revenue stories | Dioba blog', url=SITE + '/blog/',
                        description='Real stories of small indie games that took off, what they earned, and what revenue-sharing teams can learn from them. Every fact sourced.',
                        ogtype='website', ogtitle='Dioba blog: indie games that made money', ld=ld)
            + """
  <main class="blog-index">
    <header class="post-head">
      <h1 class="h1">Blog</h1>
      <p class="lead">Real stories of small indie games that took off, what they earned, and what teams who share revenue can learn from them. Every fact comes with its sources.</p>
      <p class="post-meta small"><a href="/blog/feed.xml">RSS feed</a></p>
    </header>
    <ol class="post-list" reversed>
%s
    </ol>
  </main>
""" % (items or '      <li class="post-item"><p>The first post is on its way.</p></li>')
            + FOOT)


def feed(posts):
    def rfc822(d):
        return dt.datetime.combine(dt.date.fromisoformat(d), dt.time(9, 0)).strftime('%a, %d %b %Y %H:%M:%S +0000')
    items = ''.join("""
    <item>
      <title>%s</title>
      <link>%s/blog/%s/</link>
      <guid isPermaLink="true">%s/blog/%s/</guid>
      <pubDate>%s</pubDate>
      <description>%s</description>
    </item>""" % (html.escape(p['title']), SITE, p['slug'], SITE, p['slug'], rfc822(p['date']), html.escape(p['description'])) for p in posts)
    return """<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Dioba blog</title>
    <link>%s/blog/</link>
    <atom:link href="%s/blog/feed.xml" rel="self" type="application/rss+xml"/>
    <description>Real stories of small indie games that took off, and what revenue-sharing teams can learn from them.</description>
    <language>en</language>%s
  </channel>
</rss>
""" % (SITE, SITE, items)


def sitemap_part(posts):
    newest = posts[0]['date'] if posts else dt.date.today().isoformat()
    rows = ['  <url><loc>%s/blog/</loc><lastmod>%s</lastmod><priority>0.7</priority></url>' % (SITE, newest)]
    rows += ['  <url><loc>%s/blog/%s/</loc><lastmod>%s</lastmod><priority>0.6</priority></url>' % (SITE, p['slug'], p.get('updated', p['date'])) for p in posts]
    return '\n'.join(rows)


def llms_part(posts):
    rows = ['- [Blog](https://dioba.app/blog/): real stories of small indie games that took off, with sources.']
    rows += ['- [%s](https://dioba.app/blog/%s/): %s' % (p['title'], p['slug'], p['description']) for p in posts]
    return '\n'.join(rows)


def splice(text, start, end, part, where):
    block = '%s\n%s\n%s' % (start, part, end)
    if start in text:
        return re.sub(re.escape(start) + r'.*?' + re.escape(end), lambda _: block, text, flags=re.S)
    return where(text, block)


def outputs(posts):
    files = {os.path.join(OUT, 'index.html'): index_page(posts), os.path.join(OUT, 'feed.xml'): feed(posts)}
    for p in posts:
        files[os.path.join(OUT, p['slug'], 'index.html')] = post_page(p)
    sm_path, llms_path = os.path.join(ROOT, 'sitemap.xml'), os.path.join(ROOT, 'llms.txt')
    files[sm_path] = splice(open(sm_path, encoding='utf-8').read(), '  <!-- blog:start (written by tools/blog.py) -->',
                            '  <!-- blog:end -->', sitemap_part(posts), lambda t, b: t.replace('</urlset>', b + '\n</urlset>'))
    files[llms_path] = splice(open(llms_path, encoding='utf-8').read(), '<!-- blog:start (written by tools/blog.py) -->',
                              '<!-- blog:end -->', llms_part(posts),
                              lambda t, b: t.replace('\n## Pricing', '\n## Blog\n\n' + b + '\n\n## Pricing', 1))
    return files


# ---------- rules ----------

def problems(posts):
    bad, slugs = [], set()
    today = dt.date.today()
    for p in posts:
        f = p['file']
        need = [k for k in REQUIRED if not (k == 'game' and p.get('kind') == 'guide')]
        for k in need:
            if not p.get(k):
                bad.append('%s: missing "%s" in the front matter' % (f, k))
        if any(not p.get(k) for k in need):
            continue
        if p.get('kind') not in (None, 'guide'):
            bad.append('%s: kind must be "guide" or left out' % f)
        if not re.fullmatch(r'[a-z0-9]+(-[a-z0-9]+)*', p['slug']) or f != p['slug'] + '.md':
            bad.append('%s: slug must be lowercase-with-dashes and match the file name' % f)
        if p['slug'] in slugs:
            bad.append('%s: slug used twice' % f)
        slugs.add(p['slug'])
        if len(p['title']) > 70:
            bad.append('%s: title is %d characters, keep it to 70' % (f, len(p['title'])))
        if not 70 <= len(p['description']) <= 160:
            bad.append('%s: description is %d characters, it must be 70-160' % (f, len(p['description'])))
        for k in ('date', 'updated'):
            if p.get(k):
                try:
                    if dt.date.fromisoformat(p[k]) > today:
                        bad.append('%s: %s is in the future' % (f, k))
                except ValueError:
                    bad.append('%s: %s must be YYYY-MM-DD' % (f, k))
        body = p['body']
        n = words(body)
        if not 500 <= n <= 2000:
            bad.append('%s: %d words before Sources, it must be 500-2000' % (f, n))
        if re.search(r'<[a-zA-Z/!]', body):
            bad.append('%s: raw HTML is not allowed in a post' % f)
        if body.count('## Sources') != 1:
            bad.append('%s: needs exactly one "## Sources" heading, at the end' % f)
        else:
            src = body.split('## Sources')[1]
            links = re.findall(r'\]\((https?://[^)\s]+)\)', src)
            hosts = {urlparse(u).netloc.lower().removeprefix('www.') for u in links}
            if len(links) < 3 or len(hosts) < 2:
                bad.append('%s: Sources needs at least 3 links from at least 2 different sites (has %d from %d)' % (f, len(links), len(hosts)))
            if re.search(r'\n#{2,3} ', src):
                bad.append('%s: nothing may come after the Sources list' % f)
        for q in re.findall(r'["“]([^"”]+)["”]', body.split('## Sources')[0]):
            if len(q.split()) > MAX_QUOTE_WORDS:
                bad.append('%s: a quote is %d words, keep quotes under 15 words: "%s…"' % (f, len(q.split()), q[:40]))
        if 'example.com' in body or 'One or two plain sentences' in p['description']:
            bad.append('%s: template text is still in the post' % f)
    return bad


def main(argv):
    cmd = argv[1] if len(argv) > 1 else 'check'
    if cmd == 'new':
        slug = argv[2]
        path = os.path.join(SRC, slug + '.md')
        os.makedirs(SRC, exist_ok=True)
        if os.path.exists(path):
            sys.exit(path + ' already exists')
        open(path, 'w', encoding='utf-8').write(TEMPLATE.format(title='Title, at most 70 characters', date=dt.date.today().isoformat(), slug=slug))
        print('Started', os.path.relpath(path, ROOT))
        return
    posts = load_posts()
    bad = problems(posts)
    if bad:
        sys.exit('Blog check failed:\n- ' + '\n- '.join(bad))
    files = outputs(posts)
    if cmd == 'build':
        if os.path.isdir(OUT):                              # remove pages of posts that no longer exist
            for d in os.listdir(OUT):
                if os.path.isdir(os.path.join(OUT, d)) and d not in {p['slug'] for p in posts}:
                    import shutil; shutil.rmtree(os.path.join(OUT, d))
        for path, text in files.items():
            os.makedirs(os.path.dirname(path), exist_ok=True)
            open(path, 'w', encoding='utf-8').write(text)
        print('Built %d post(s): %s' % (len(posts), ', '.join('/blog/%s/' % p['slug'] for p in posts) or 'none'))
    elif cmd == 'check':
        stale = [os.path.relpath(p, ROOT) for p, t in files.items() if not os.path.exists(p) or open(p, encoding='utf-8').read() != t]
        if os.path.isdir(OUT):
            stale += ['blog/%s/ (no post for it)' % d for d in os.listdir(OUT)
                      if os.path.isdir(os.path.join(OUT, d)) and d not in {p['slug'] for p in posts}]
        if stale:
            sys.exit('Blog check failed: run python3 tools/blog.py build. Out of date: ' + ', '.join(stale))
        print('Blog check OK: %d post(s)' % len(posts))
    else:
        sys.exit(__doc__)


if __name__ == '__main__':
    main(sys.argv)
