#!/usr/bin/env python3
"""
dioba.app API: sign-ups, the private admin page and Dioba Sync licence keys.

Python standard library only (no packages to install). Runs behind nginx on 127.0.0.1.

  python3 dioba_api.py serve [--port 8787] [--db PATH] [--static DIR]
  python3 dioba_api.py set-password [--db PATH]
  python3 dioba_api.py export [--db PATH]          (all sign-ups as CSV on stdout)

Routes
  POST /api/signup            reserve a founding spot, or ask for the Google Sheet
  POST /api/licence/check     the Dioba Sync sheet checks its licence (sends only the key and the sheet's ID)
  GET  /api/health            "ok"
  GET  /admin                 private admin page (password)
  GET  /admin/export.csv      sign-ups as CSV (password)
  POST /admin/...             delete a sign-up, create / revoke / restore a licence (password + form token)
  POST /admin/accounts/...    Dioba Sync accounts: add (test) accounts, login links, invites, delete

The Dioba Sync accounts live in the web app (app/, port 8790). This page reaches them through the app's /internal/
address on 127.0.0.1, with the shared token in /etc/dioba-api/bridge.token (made by app/install-app.sh).

--static DIR also serves the website's files (for local testing; in production nginx serves them).
"""

import argparse
import base64
import csv
import datetime as dt
import getpass
import hashlib
import hmac
import html
import io
import json
import mimetypes
import os
import re
import secrets
import sqlite3
import sys
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
from contextlib import contextmanager
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DEFAULT_DB = os.environ.get('DIOBA_DB', '/var/lib/dioba-api/dioba.db')
MAX_BODY = 16 * 1024
MAX_IMPORT = 5 * 1024 * 1024    # a Google Forms CSV upload on the admin page
EMAIL_RE = re.compile(r'^[^@\s<>"]{1,64}@[^@\s<>"]{1,255}\.[A-Za-z]{2,}$')
KINDS = {'reserve': 'Founding spot', 'sheet': 'Google Sheet'}
PAY99 = ('yes', 'maybe', 'no')
ON_STEAM = ('yes', 'soon', 'no')
PLANS = ('founding', 'indie', 'studio', 'publisher')
# Anonymous counters for the free tools: what people do, counted per day. No IP, cookie, time or id is stored.
EVENTS = {
    'calc_start': 'Started using the calculator',
    'calc_csv_import': 'Imported a sales report',
    'calc_csv_download': 'Downloaded payouts (CSV)',
    'calc_print': 'Saved or printed a statement',
    'calc_remind': 'Added the monthly reminder',
    'calc_sync_click': 'Clicked through to Dioba Sync',
    'steam_used': 'Used the Steam payout calculator',
    'steam_to_calc': 'Went from the Steam tool to the calculator',
}
EVENT_LIMIT = 60          # counted events per address per hour; more are dropped
FEEDBACK_PAGES = {'calculator': '/calculator/', 'steam-payout': '/tools/steam-payout/'}
FEEDBACK_MAX = 2000
KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'   # no 0/O or 1/I
APP_URL = os.environ.get('DIOBA_APP_URL', 'http://127.0.0.1:8790')
BRIDGE_TOKEN_FILE = os.environ.get('DIOBA_BRIDGE_TOKEN_FILE', '/etc/dioba-api/bridge.token')

SCHEMA = """
CREATE TABLE IF NOT EXISTS signups (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('reserve', 'sheet')),
  email TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  studio TEXT NOT NULL DEFAULT '',
  game TEXT NOT NULL DEFAULT '',
  on_steam TEXT NOT NULL DEFAULT '',
  team_size TEXT NOT NULL DEFAULT '',
  pay99 TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  updates INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (kind, email)
);
CREATE TABLE IF NOT EXISTS licences (
  key TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  studio TEXT NOT NULL DEFAULT '',
  plan TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  expires_at TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS licence_sheets (
  key TEXT NOT NULL,
  sheet_id TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  checks INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (key, sheet_id)
);
CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (
  day TEXT NOT NULL,
  name TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, name)
);
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  page TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
);
"""


def now():
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace('+00:00', 'Z')


# ---------------------------------------------------------------- database

class Store:
    def __init__(self, path):
        self.path = path
        d = os.path.dirname(os.path.abspath(path))
        os.makedirs(d, exist_ok=True)
        self.lock = threading.Lock()
        with self.db() as c:
            c.executescript(SCHEMA)
            if not self.setting(c, 'secret'):
                c.execute('INSERT INTO settings VALUES (?, ?)', ('secret', secrets.token_hex(32)))

    @contextmanager
    def db(self):
        """A connection that commits on success and is always closed."""
        c = self.connect()
        try:
            yield c
            c.commit()
        except Exception:
            c.rollback()
            raise
        finally:
            c.close()

    def connect(self):
        c = sqlite3.connect(self.path, timeout=10)
        c.row_factory = sqlite3.Row
        c.execute('PRAGMA journal_mode=WAL')
        c.execute('PRAGMA foreign_keys=ON')
        return c

    @staticmethod
    def setting(c, name):
        r = c.execute('SELECT value FROM settings WHERE name = ?', (name,)).fetchone()
        return r['value'] if r else None

    def get_setting(self, name):
        with self.db() as c:
            return self.setting(c, name)

    def set_setting(self, name, value):
        with self.lock, self.db() as c:
            c.execute('INSERT INTO settings VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value', (name, value))

    # anonymous counters and feedback
    def add_event(self, name):
        day = dt.datetime.now(dt.timezone.utc).date().isoformat()
        with self.lock, self.db() as c:
            c.execute('INSERT INTO events (day, name, count) VALUES (?, ?, 1) '
                      'ON CONFLICT(day, name) DO UPDATE SET count = count + 1', (day, name))

    def event_counts(self):
        """{name: (last 7 days, last 30 days)}, today included."""
        today = dt.datetime.now(dt.timezone.utc).date()
        d7, d30 = (today - dt.timedelta(days=6)).isoformat(), (today - dt.timedelta(days=29)).isoformat()
        with self.db() as c:
            rows = c.execute('SELECT name, SUM(CASE WHEN day >= ? THEN count ELSE 0 END) AS w, SUM(count) AS m '
                             'FROM events WHERE day >= ? GROUP BY name', (d7, d30)).fetchall()
        return {r['name']: (r['w'], r['m']) for r in rows}

    def add_feedback(self, page, text):
        with self.lock, self.db() as c:
            c.execute('INSERT INTO feedback (page, text, created_at) VALUES (?, ?, ?)', (page, text, now()))

    def feedback(self, limit=200):
        with self.db() as c:
            return [dict(r) for r in c.execute('SELECT * FROM feedback ORDER BY id DESC LIMIT ?', (limit,))]

    def delete_feedback(self, fid):
        with self.lock, self.db() as c:
            c.execute('DELETE FROM feedback WHERE id = ?', (fid,))

    # sign-ups
    def save_signup(self, s):
        """Insert, or update the same person's earlier answer to the same form. Returns 'new' or 'updated'."""
        t = now()
        with self.lock, self.db() as c:
            old = c.execute('SELECT id FROM signups WHERE kind = ? AND email = ?', (s['kind'], s['email'])).fetchone()
            if old:
                c.execute("""UPDATE signups SET name=?, studio=?, game=?, on_steam=?, team_size=?, pay99=?, note=?, updates=?, updated_at=?
                             WHERE id=?""", (s['name'], s['studio'], s['game'], s['on_steam'], s['team_size'], s['pay99'],
                                             s['note'], s['updates'], t, old['id']))
                return 'updated'
            c.execute("""INSERT INTO signups (kind, email, name, studio, game, on_steam, team_size, pay99, note, updates, created_at, updated_at)
                         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
                      (s['kind'], s['email'], s['name'], s['studio'], s['game'], s['on_steam'], s['team_size'], s['pay99'],
                       s['note'], s['updates'], t, t))
            return 'new'

    def import_signup(self, s, created_at):
        """Adds an older answer (from Google Forms). Never overwrites someone already in the database. True if added."""
        with self.lock, self.db() as c:
            cur = c.execute("""INSERT OR IGNORE INTO signups (kind, email, name, studio, game, on_steam, team_size, pay99, note, updates, created_at, updated_at)
                               VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
                            (s['kind'], s['email'], s['name'], s['studio'], s['game'], s['on_steam'], s['team_size'], s['pay99'],
                             s['note'], s['updates'], created_at, created_at))
            return cur.rowcount == 1

    def signups(self, kind=None):
        with self.db() as c:
            if kind:
                return [dict(r) for r in c.execute('SELECT * FROM signups WHERE kind = ? ORDER BY created_at DESC, id DESC', (kind,))]
            return [dict(r) for r in c.execute('SELECT * FROM signups ORDER BY created_at DESC, id DESC')]

    def delete_signup(self, sid):
        with self.lock, self.db() as c:
            return c.execute('DELETE FROM signups WHERE id = ?', (sid,)).rowcount

    def gate(self):
        """The 'yes to paying' check from the plan: 10 yes answers from at least 7 different studios."""
        with self.db() as c:
            rows = c.execute("SELECT studio, email FROM signups WHERE kind = 'reserve' AND pay99 = 'yes'").fetchall()
            total = c.execute("SELECT COUNT(*) FROM signups WHERE kind = 'reserve'").fetchone()[0]
            maybe = c.execute("SELECT COUNT(*) FROM signups WHERE kind = 'reserve' AND pay99 = 'maybe'").fetchone()[0]
            steam = c.execute("SELECT COUNT(*) FROM signups WHERE kind = 'reserve' AND on_steam = 'yes'").fetchone()[0]
            sheet = c.execute("SELECT COUNT(*) FROM signups WHERE kind = 'sheet'").fetchone()[0]
        studios = {(r['studio'].strip().lower() or r['email'].lower()) for r in rows}
        return {'yes': len(rows), 'studios': len(studios), 'maybe': maybe, 'reservations': total, 'on_steam': steam, 'sheet': sheet}

    # licences
    def create_licence(self, email, studio, plan, expires_at, note):
        key = 'DIOBA-' + '-'.join(''.join(secrets.choice(KEY_ALPHABET) for _ in range(4)) for _ in range(4))
        with self.lock, self.db() as c:
            c.execute('INSERT INTO licences (key, email, studio, plan, expires_at, note, created_at) VALUES (?,?,?,?,?,?,?)',
                      (key, email, studio, plan, expires_at, note, now()))
        return key

    def set_licence_status(self, key, status):
        with self.lock, self.db() as c:
            return c.execute('UPDATE licences SET status = ? WHERE key = ?', (status, key)).rowcount

    def licences(self):
        with self.db() as c:
            out = []
            for r in c.execute('SELECT * FROM licences ORDER BY created_at DESC'):
                d = dict(r)
                s = c.execute('SELECT COUNT(*) AS n, MAX(last_seen) AS last FROM licence_sheets WHERE key = ?', (r['key'],)).fetchone()
                d['sheets'] = s['n']
                d['last_seen'] = s['last'] or ''
                out.append(d)
            return out

    def check_licence(self, key, sheet_id):
        with self.lock, self.db() as c:
            r = c.execute('SELECT * FROM licences WHERE key = ?', (key,)).fetchone()
            if not r:
                return {'valid': False, 'reason': 'unknown'}
            t = now()
            c.execute("""INSERT INTO licence_sheets (key, sheet_id, first_seen, last_seen, checks) VALUES (?,?,?,?,1)
                         ON CONFLICT(key, sheet_id) DO UPDATE SET last_seen = excluded.last_seen, checks = checks + 1""",
                      (key, sheet_id, t, t))
            if r['status'] != 'active':
                return {'valid': False, 'reason': 'revoked'}
            if r['expires_at'] and r['expires_at'] < t[:10]:
                return {'valid': False, 'reason': 'expired', 'expires_at': r['expires_at']}
            return {'valid': True, 'plan': r['plan'], 'expires_at': r['expires_at']}


# ---------------------------------------------------------------- passwords

SCRYPT_N, SCRYPT_R, SCRYPT_P = 2 ** 15, 8, 1      # about 32 MB and a tenth of a second per check


def _scrypt(pw, salt, n, r, p):
    return hashlib.scrypt(pw.encode('utf-8'), salt=salt, n=n, r=r, p=p, maxmem=128 * 1024 * 1024, dklen=32)


def hash_password(pw, salt=None):
    """scrypt, a memory-hard hash, so a stolen database can't be cracked quickly on graphics cards."""
    salt = salt or secrets.token_bytes(16)
    h = _scrypt(pw, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P)
    return 'scrypt$%d$%d$%d$%s$%s' % (SCRYPT_N, SCRYPT_R, SCRYPT_P, base64.b64encode(salt).decode(), base64.b64encode(h).decode())


def verify_password(pw, stored):
    """Checks scrypt hashes, and the PBKDF2 hashes of earlier versions (see needs_rehash)."""
    try:
        parts = stored.split('$')
        if parts[0] == 'scrypt':
            n, r, p, salt, h = int(parts[1]), int(parts[2]), int(parts[3]), parts[4], parts[5]
            return hmac.compare_digest(_scrypt(pw, base64.b64decode(salt), n, r, p), base64.b64decode(h))
        if parts[0] == 'pbkdf2_sha256':
            rounds, salt, h = parts[1:]
            calc = hashlib.pbkdf2_hmac('sha256', pw.encode('utf-8'), base64.b64decode(salt), int(rounds))
            return hmac.compare_digest(calc, base64.b64decode(h))
        return False
    except Exception:
        return False


def needs_rehash(stored):
    """True for hashes from earlier versions or weaker settings: they're replaced at the next correct login."""
    return not stored.startswith('scrypt$%d$%d$%d$' % (SCRYPT_N, SCRYPT_R, SCRYPT_P))


# ---------------------------------------------------------------- limits

class RateLimit:
    """In-memory, per IP. Nothing about visitors is written to disk."""
    def __init__(self, limit, window):
        self.limit, self.window, self.hits, self.lock = limit, window, {}, threading.Lock()

    def hit(self, ip):
        t = time.time()
        with self.lock:
            q = [x for x in self.hits.get(ip, []) if t - x < self.window]
            q.append(t)
            self.hits[ip] = q
            if len(self.hits) > 10000:   # keep memory bounded
                self.hits = {k: v for k, v in self.hits.items() if v and t - v[-1] < self.window}
            return len(q) <= self.limit

    def blocked(self, ip):
        t = time.time()
        with self.lock:
            return len([x for x in self.hits.get(ip, []) if t - x < self.window]) >= self.limit


# ---------------------------------------------------------------- validation

def clean(v, n):
    v = (v or '').replace('\r', ' ').replace('\n', ' ').strip()
    return v[:n]


def parse_signup(f):
    """Returns (signup, error). f is a dict of single string values."""
    if f.get('website'):                       # honeypot: people never see this field
        return None, 'spam'
    kind = f.get('kind', '')
    if kind not in KINDS:
        return None, 'Unknown form.'
    email = clean(f.get('email'), 254).lower()
    if not EMAIL_RE.match(email):
        return None, 'Please enter a valid email address.'
    s = {
        'kind': kind, 'email': email,
        'name': clean(f.get('name'), 120), 'studio': clean(f.get('studio'), 120), 'game': clean(f.get('game'), 200),
        'on_steam': f.get('on_steam', '') if f.get('on_steam', '') in ON_STEAM else '',
        'team_size': clean(f.get('team_size'), 10), 'pay99': f.get('pay99', '') if f.get('pay99', '') in PAY99 else '',
        'note': clean(f.get('note'), 1000), 'updates': 1 if f.get('updates') in ('1', 'on', 'true', 'yes') else 0,
    }
    if s['team_size'] and not s['team_size'].isdigit():
        return None, 'People on the revenue share should be a number.'
    if kind == 'reserve':
        if not s['studio']:
            return None, 'Please enter your studio or team name.'
        if not s['pay99']:
            return None, 'Please answer the question about paying for Dioba Sync.'
    return s, None


def csv_cell(v):
    """Stops spreadsheet apps from running a cell as a formula."""
    v = '' if v is None else str(v)
    return "'" + v if v[:1] in ('=', '+', '-', '@', '\t', '\r') else v


# ---------------------------------------------------------------- Google Forms import

def _answer(v, table):
    v = (v or '').strip().lower()
    for word, out in table:
        if v.startswith(word):
            return out
    return ''


def _form_date(v):
    """Google Forms timestamps differ by locale: 2026/11/24 21:41:03, 11/24/2026 21:41:03, 24.11.2026 21:41:03"""
    v = (v or '').strip()
    m = re.match(r'^(\d{4})[/-](\d{1,2})[/-](\d{1,2})', v)
    if m:
        y, mo, d = m.groups()
    else:
        m = re.match(r'^(\d{1,2})([./-])(\d{1,2})[./-](\d{4})', v)
        if not m:
            return now()
        a, sep, b, y = m.groups()
        d, mo = (a, b) if sep == '.' else (b, a)    # dots: day first; slashes: month first (Google's US style)
    try:
        return dt.date(int(y), int(mo), int(d)).isoformat() + 'T00:00:00Z'
    except ValueError:
        return now()


YES_NO_MAYBE = (('yes', 'yes'), ('da', 'yes'), ('maybe', 'maybe'), ('možda', 'maybe'), ('mozda', 'maybe'), ('no', 'no'), ('ne', 'no'))
STEAM_ANSWERS = (('yes', 'yes'), ('da', 'yes'), ('soon', 'soon'), ('not yet', 'soon'), ('launch', 'soon'), ('uskoro', 'soon'), ('no', 'no'), ('ne', 'no'))


def google_forms_rows(text, kind):
    """Reads a Google Forms responses CSV. Columns are found from the question titles.
    Returns (rows, skipped) where rows are (signup, created_at)."""
    rows = list(csv.reader(io.StringIO(text.lstrip('﻿'))))
    if not rows:
        return [], 0
    head = [h.strip().lower() for h in rows[0]]

    taken = set()

    def has(h, w):
        # short words must be whole words ("ime" must not match "timestamp"); longer ones may start a word
        return re.search(r'\b' + re.escape(w) + (r'\b' if len(w) <= 4 else ''), h) is not None

    def col(words, avoid=()):
        for i, h in enumerate(head):
            if i not in taken and any(has(h, w) for w in words) and not any(has(h, a) for a in avoid):
                taken.add(i)
                return i
        return None

    c = {}
    c['time'] = col(('timestamp', 'vremenska oznaka'))
    c['email'] = col(('email', 'e-mail', 'e-pošta', 'adresa e-pošte'))
    c['studio'] = col(('studio', 'team name', 'company', 'tvrtka'))
    c['name'] = col(('your name', 'name', 'ime'), avoid=('studio', 'team', 'game', 'company', 'email'))
    c['game'] = col(('game', 'igra', 'igre'))
    c['pay99'] = col(('99', 'pay', 'price', 'platili'))
    c['on_steam'] = col(('steam',))
    c['team_size'] = col(('how many', 'people', 'collaborators', 'koliko'))
    c['updates'] = col(('update', 'updates', 'newsletter', 'novosti'))
    used = taken
    out, skipped = [], 0
    for r in rows[1:]:
        def get(k):
            return r[c[k]] if c[k] is not None and c[k] < len(r) else ''
        email = clean(get('email'), 254).lower()
        if not EMAIL_RE.match(email):
            skipped += 1
            continue
        extra = ['%s: %s' % (rows[0][i].strip(), r[i].strip()) for i in range(len(r))
                 if i not in used and i < len(rows[0]) and r[i].strip()]
        size = re.search(r'\d+', get('team_size'))
        if c['updates'] is None:
            updates = 1     # the old forms said updates came with the email
        else:
            updates = 1 if _answer(get('updates'), YES_NO_MAYBE) == 'yes' or get('updates').strip().lower() in ('on', 'true', 'checked') else 0
        s = {
            'kind': kind, 'email': email, 'name': clean(get('name'), 120), 'studio': clean(get('studio'), 120),
            'game': clean(get('game'), 200), 'on_steam': _answer(get('on_steam'), STEAM_ANSWERS),
            'team_size': size.group(0)[:4] if size else '', 'pay99': _answer(get('pay99'), YES_NO_MAYBE),
            'note': clean(('Imported from Google Forms. ' + '; '.join(extra)).strip(), 1000),
            'updates': updates,
        }
        out.append((s, _form_date(get('time'))))
    return out, skipped


# ---------------------------------------------------------------- Dioba Sync accounts

class AccountsError(Exception):
    pass


class Accounts:
    """Talks to the Dioba Sync web app's /internal/ address, which only answers this server with the shared token."""

    def __init__(self, url=APP_URL, token=None, token_file=BRIDGE_TOKEN_FILE):
        self.url, self._token, self.token_file = url.rstrip('/'), token, token_file

    def token(self):
        if self._token:
            return self._token
        try:
            with open(self.token_file, encoding='utf-8') as fh:
                return fh.read().strip()
        except OSError:
            return ''

    def call(self, method, path, data=None):
        token = self.token()
        if not token:
            raise AccountsError('Not connected to the web app yet. On the server, as root, run: sh /opt/dioba-site/app/install-app.sh')
        body = json.dumps(data or {}).encode() if method == 'POST' else None
        req = urllib.request.Request(self.url + path, data=body, method=method,
                                     headers={'X-Dioba-Bridge': token, 'Content-Type': 'application/json'})
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                return json.loads(r.read().decode('utf-8'))
        except urllib.error.HTTPError as e:
            try:
                msg = json.loads(e.read().decode('utf-8')).get('error')
            except Exception:
                msg = None
            if e.code == 404 and not msg or msg == 'Not found':
                raise AccountsError('The web app refused the connection. On the server, as root, run: sh /opt/dioba-site/app/install-app.sh')
            raise AccountsError(msg or 'The web app answered with an error (%d).' % e.code)
        except (urllib.error.URLError, OSError, ValueError):
            raise AccountsError("The Dioba Sync web app isn't answering. On the server: systemctl status dioba-studio")

    def overview(self):
        """The accounts and recent actions, or an error message to show instead."""
        try:
            return self.call('GET', '/internal/accounts')
        except AccountsError as e:
            return str(e)


def accounts_section(data, token, shown=None):
    """The "Dioba Sync accounts" part of the admin page."""
    t = '<input type="hidden" name="token" value="%s">' % esc(token)
    head = ('<h2 id="accounts">Dioba Sync accounts</h2>'
            '<p class="sub">Accounts for the web app (<a href="/studio/login">dioba.app/studio</a>). To try it as a studio: add a test account '
            'with sample data, press <b>Login link</b> next to it, and open the link in a private window.</p>')
    if shown:
        head += ('<div class="linkbox"><b>Login link for %s</b><input class="input" readonly value="%s" aria-label="Login link" onclick="this.select()">'
                 '<span class="small">Open it in a private window. It works once, for %d minutes.</span></div>'
                 % (esc(shown['name']), esc(shown['link']), int(shown.get('minutes') or 60)))
    if isinstance(data, str):
        return head + '<p class="notice warn" role="status">%s</p>' % esc(data)
    accounts, events = data.get('accounts', []), data.get('events', [])

    def act(a, what, label, confirm=''):
        return ('<form method="post" action="/admin/accounts/%s"%s>%s<input type="hidden" name="id" value="%d">'
                '<button class="link%s" type="submit">%s</button></form>'
                % (what, (' onsubmit="return confirm(\'%s\')"' % esc(confirm)) if confirm else '', t, int(a['id']),
                   ' danger' if what == 'delete' else '', esc(label)))

    def delete(a):
        if a.get('is_test'):
            return act(a, 'delete', 'Delete', 'Delete this test account and everything in it?')
        return ('<details class="del"><summary>Delete…</summary><form method="post" action="/admin/accounts/delete">%s'
                '<input type="hidden" name="id" value="%d"><input class="input" name="confirm" placeholder="Type %s" aria-label="Type the email to confirm" autocomplete="off" required>'
                '<button class="link danger" type="submit">Delete account</button></form></details>' % (t, int(a['id']), esc(a['email'])))

    def day(v):
        return esc((v or '')[:10]) or '<span class="dim">never</span>'

    rows = ''.join(
        '<tr><td><b>%s</b>%s<div class="dim">%s</div></td><td>%s</td><td>%s</td><td class="n">%s / %s / %s</td><td>%s</td><td><div class="acts">%s%s%s</div></td></tr>'
        % (esc(a['name']), ' <span class="pill">Test</span>' if a.get('is_test') else '', esc(a['email']), day(a.get('created_at')), day(a.get('last_login')),
           int(a.get('games') or 0), int(a.get('people') or 0), int(a.get('statements') or 0),
           ('Error' if a.get('last_error') else 'Key …' + esc(a['key_hint'])) if a.get('key_hint') else '<span class="dim">No key</span>',
           act(a, 'link', 'Login link'), act(a, 'invite', 'Send invite') if a.get('can_mail') else '', delete(a)) for a in accounts
    ) or '<tr><td colspan="6" class="empty">No accounts yet.</td></tr>'
    tests = sum(1 for a in accounts if a.get('is_test'))
    form = ('<form class="new" method="post" action="/admin/accounts/add">%s'
            '<label>Studio name<input class="input" name="name" required maxlength="80" placeholder="e.g. Moth Games"></label>'
            '<label>Email (optional for a test account)<input class="input" name="email" type="email" maxlength="254"></label>'
            '<label>Sample statements go to (optional)<input class="input" name="sample_email" type="email" maxlength="254" placeholder="your email"></label>'
            '<span class="checks"><label class="chk"><input type="checkbox" name="test" value="1" checked> Test account</label>'
            '<label class="chk"><input type="checkbox" name="sample" value="1" checked> Sample game, 6 months of revenue, 3 people</label>'
            '<label class="chk"><input type="checkbox" name="invite" value="1"> Email them an invite</label></span>'
            '<button class="btn btn-primary btn-sm" type="submit">Add account</button></form>' % t)
    bulk = ('<form method="post" action="/admin/accounts/delete-tests" onsubmit="return confirm(\'Delete all %d test accounts and everything in them?\')" style="margin-top:var(--s-3)">%s'
            '<button class="link danger" type="submit">Delete all %d test account%s</button></form>' % (tests, t, tests, '' if tests == 1 else 's')) if tests else ''
    log = ('<details style="margin-top:var(--s-3)"><summary class="small">Recent account actions</summary><div class="wrap" style="margin-top:var(--s-2)"><table>%s</table></div></details>'
           % ''.join('<tr><td>%s</td><td>%s</td></tr>' % (esc((e.get('at') or '')[:16].replace('T', ' ')), esc(e.get('what'))) for e in events)) if events else ''
    return (head + form + '<div class="wrap"><table><tr><th>Studio</th><th>Created</th><th>Last login</th><th>Games / people / sent</th><th>Steam</th><th></th></tr>'
            + rows + '</table></div>' + bulk + log)


# ---------------------------------------------------------------- admin page

def esc(v):
    return html.escape('' if v is None else str(v), quote=True)


def admin_page(store, token, notice='', accounts='', shown=None, warn=False):
    g = store.gate()
    res, sheet, lic = store.signups('reserve'), store.signups('sheet'), store.licences()

    def gate_row(label, have, target, ok):
        return ('<tr><td>%s</td><td class="n">%s</td><td>%s</td><td class="%s">%s</td></tr>'
                % (esc(label), esc(have), esc(target), 'ok' if ok else 'no', 'Passed' if ok else 'Not yet'))

    def del_form(sid):
        return ('<form method="post" action="/admin/signups/delete" onsubmit="return confirm(\'Delete this person\\\'s answers? This cannot be undone.\')">'
                '<input type="hidden" name="token" value="%s"><input type="hidden" name="id" value="%d">'
                '<button class="link danger" type="submit">Delete</button></form>' % (esc(token), sid))

    def lic_form(key, action, label):
        return ('<form method="post" action="/admin/licences/%s"><input type="hidden" name="token" value="%s">'
                '<input type="hidden" name="key" value="%s"><button class="link" type="submit">%s</button></form>'
                % (action, esc(token), esc(key), esc(label)))

    pay_label = {'yes': 'Yes', 'maybe': 'Maybe', 'no': 'No', '': ''}

    # "Email the people who said yes": the plan's next step after counting the gate
    subject = 'Dioba Sync beta: three quick questions'
    body = ('Hi,\n\nThank you for reserving a founding spot in Dioba Sync. Before the beta starts, three quick questions:\n\n'
            '1. Is your game earning on Steam now?\n'
            '2. How many people are on your revenue share?\n'
            '3. Would you be comfortable connecting a Steam financial API key to Dioba? '
            'It is encrypted, locked to Dioba\'s server address, and you can revoke it in Steamworks at any time. '
            'How it works: https://dioba.app/sync.html\n\n'
            'A short reply is perfect.\n\nThanks,\nMarko\nhello@dioba.app')

    def email_group(label, rows):
        emails = sorted({r['email'] for r in rows})
        if not emails:
            return '<tr><td>%s</td><td class="n">0</td><td colspan="2" class="no">Nobody yet</td></tr>' % esc(label)
        mailto = 'mailto:?bcc=%s&subject=%s&body=%s' % (urllib.parse.quote(','.join(emails), safe='@,'),
                                                       urllib.parse.quote(subject), urllib.parse.quote(body))
        return ('<tr><td>%s</td><td class="n">%d</td><td><a class="btn btn-sm" href="%s">Write to them (Bcc)</a></td>'
                '<td><textarea class="emails" readonly rows="1" aria-label="%s emails">%s</textarea></td></tr>'
                % (esc(label), len(emails), esc(mailto), esc(label), esc(', '.join(emails))))

    email_rows = (email_group('Said yes to paying', [r for r in res if r['pay99'] == 'yes']) +
                  email_group('Said maybe', [r for r in res if r['pay99'] == 'maybe']) +
                  email_group('Earning on Steam now', [r for r in res if r['on_steam'] == 'yes']))
    res_rows = ''.join(
        '<tr><td>%s</td><td>%s</td><td>%s</td><td>%s</td><td>%s</td><td class="n">%s</td><td><b>%s</b></td><td>%s</td><td>%s</td><td>%s</td></tr>'
        % (esc(r['created_at'][:10]), esc(r['email']), esc(r['name']), esc(r['studio']), esc(r['game']), esc(r['team_size']),
           esc(pay_label.get(r['pay99'], '')), esc(r['on_steam']), esc(r['note']), del_form(r['id'])) for r in res
    ) or '<tr><td colspan="10" class="empty">No reservations yet.</td></tr>'
    sheet_rows = ''.join(
        '<tr><td>%s</td><td>%s</td><td>%s</td><td>%s</td><td>%s</td><td>%s</td></tr>'
        % (esc(r['created_at'][:10]), esc(r['email']), esc(r['name']), esc(r['studio']), 'Yes' if r['updates'] else 'No', del_form(r['id'])) for r in sheet
    ) or '<tr><td colspan="6" class="empty">No Google Sheet requests yet.</td></tr>'
    lic_rows = ''.join(
        '<tr><td><code>%s</code></td><td>%s</td><td>%s</td><td>%s</td><td>%s</td><td>%s</td><td class="n">%s</td><td>%s</td><td>%s</td></tr>'
        % (esc(l['key']), esc(l['email']), esc(l['studio']), esc(l['plan']), esc(l['status']), esc(l['expires_at'] or 'Never'),
           esc(l['sheets']), esc(l['last_seen'][:10]),
           lic_form(l['key'], 'revoke', 'Revoke') if l['status'] == 'active' else lic_form(l['key'], 'restore', 'Restore')) for l in lic
    ) or '<tr><td colspan="9" class="empty">No licences yet. They are only needed once Dioba Sync is paid.</td></tr>'
    plan_opts = ''.join('<option value="%s">%s</option>' % (p, p.capitalize()) for p in PLANS)
    counts = store.event_counts()
    starts = counts.get('calc_start', (0, 0))

    def share(n, base):
        return '%d%%' % round(100.0 * n / base) if base else ''
    event_rows = ''.join(
        '<tr><td>%s</td><td class="n">%d</td><td class="n">%d</td><td class="n">%s</td></tr>'
        % (esc(label), counts.get(k, (0, 0))[0], counts.get(k, (0, 0))[1],
           '' if k in ('calc_start',) or not k.startswith('calc_') else share(counts.get(k, (0, 0))[1], starts[1]))
        for k, label in EVENTS.items())
    fb_rows = ''.join(
        '<tr><td>%s</td><td>%s</td><td style="white-space:pre-wrap">%s</td><td><form method="post" action="/admin/feedback/delete">'
        '<input type="hidden" name="token" value="%s"><input type="hidden" name="id" value="%d">'
        '<button class="link danger" type="submit">Delete</button></form></td></tr>'
        % (esc(r['created_at'][:10]), esc(r['page']), esc(r['text']), esc(token), r['id']) for r in store.feedback()
    ) or '<tr><td colspan="4" class="empty">No notes yet. They come from the question box under the calculator\'s statements.</td></tr>'

    return """<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Admin | Dioba</title><link rel="stylesheet" href="/assets/tokens.css">
<style>
 main{padding:var(--s-6) 0 var(--s-8)} h2{font-size:1.2rem;margin:var(--s-7) 0 var(--s-3)} .sub{color:var(--ink-soft);margin:0 0 var(--s-4)}
 .notice{background:#E6F1F1;border:1px solid #BFDCDC;border-radius:var(--r-md);padding:var(--s-3) var(--s-4);margin:var(--s-4) 0}
 .wrap{overflow-x:auto;background:var(--surface);border:1px solid var(--line);border-radius:var(--r-lg)}
 table{width:100%%;border-collapse:collapse;font-size:.9rem} th,td{text-align:left;padding:8px 12px;border-bottom:1px solid var(--rule);vertical-align:top}
 th{font-size:.78rem;color:var(--ink-soft);font-weight:600;white-space:nowrap} tr:last-child td{border-bottom:none} td.n{text-align:right}
 td.ok{color:var(--primary);font-weight:600} td.no{color:var(--ink-soft)} td.empty{color:var(--ink-soft);text-align:center;padding:var(--s-5)}
 button.link{border:0;background:none;padding:0;font:inherit;color:var(--primary);cursor:pointer;text-decoration:underline} button.link.danger{color:var(--error)}
 form{margin:0} .new{display:flex;flex-wrap:wrap;gap:var(--s-3);align-items:flex-end;margin-bottom:var(--s-4)}
 .new label{display:flex;flex-direction:column;gap:4px;font-size:.8rem;font-weight:600;color:var(--ink-soft)}
 .top{display:flex;justify-content:space-between;align-items:center;gap:var(--s-4);flex-wrap:wrap}
 .notice.warn{background:#FBEFE7;border-color:#EFC9AF}
 .pill{display:inline-block;font-size:.72rem;font-weight:700;padding:1px 8px;border-radius:999px;background:#FBEFE7;color:#8A4B1F;vertical-align:1px}
 .dim{color:var(--ink-soft);font-size:.82rem} .acts{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:flex-start}
 .checks{display:flex;flex-wrap:wrap;gap:var(--s-2) var(--s-4);flex-basis:100%%} .new label.chk{flex-direction:row;align-items:center;gap:6px;font-weight:400;color:var(--ink);font-size:.88rem}
 details.del summary{cursor:pointer;color:var(--error)} details.del form{display:flex;flex-direction:column;gap:6px;margin-top:6px} details.del .input{min-width:14rem;padding:6px 8px;font-size:.85rem}
 .linkbox{display:flex;flex-direction:column;gap:6px;border:1px solid var(--primary);border-radius:var(--r-md);padding:var(--s-3) var(--s-4);margin:0 0 var(--s-4);background:var(--surface)} .linkbox .input{width:100%%}
 textarea.emails{width:100%%;min-width:16rem;font:inherit;font-size:.82rem;border:1px solid var(--line);border-radius:var(--r-sm);padding:6px 8px;resize:vertical;color:var(--ink-soft)}
</style></head><body><div class="container">
<header class="site-header"><a class="wordmark" href="/"><img src="/assets/logo.svg" alt="Dioba home" width="318" height="92"></a><span class="small">Admin</span></header>
<main>
<div class="top"><h1 class="h1">Admin</h1><span style="display:flex;gap:var(--s-2);flex-wrap:wrap"><a class="btn btn-sm" href="#accounts">Dioba Sync accounts</a><a class="btn btn-sm" href="/admin/export.csv">Download sign-ups (CSV)</a></span></div>
%(notice)s
%(accounts)s
<h2 id="activity">Calculator activity</h2>
<p class="sub">Counted per day with nothing about the visitor (no IP, cookie or id). Each action counts once per page visit. "Of starts" compares the last 30 days with people who started using the calculator.</p>
<div class="wrap"><table><tr><th>Action</th><th>Last 7 days</th><th>Last 30 days</th><th>Of starts</th></tr>%(events)s</table></div>
<h2 id="feedback">What would make it worth coming back to?</h2>
<p class="sub">Answers to the optional question under the free tools. No email is asked for, so you can't reply; look for patterns.</p>
<div class="wrap"><table><tr><th>Date</th><th>Page</th><th>Note</th><th></th></tr>%(fb)s</table></div>
<h2>Gate: "Yes" to paying</h2>
<p class="sub">From the plan: start charging only when every check passes. This page counts the first one.</p>
<div class="wrap"><table><tr><th>Check</th><th>Now</th><th>Target</th><th></th></tr>
%(gate1)s%(gate2)s
<tr><td>Reservations in total</td><td class="n">%(total)s</td><td>%(maybe)s said maybe, %(steam)s earn on Steam now</td><td></td></tr>
<tr><td>Google Sheet requests</td><td class="n">%(sheet)s</td><td></td><td></td></tr></table></div>
<h2>Email the people who reserved</h2>
<p class="sub">Opens your email app with everyone in Bcc and a draft asking the plan's three questions. Edit it before sending; nothing is sent from here.</p>
<div class="wrap"><table><tr><th>Who</th><th>People</th><th></th><th>Addresses (to copy)</th></tr>%(emails)s</table></div>
<h2>Import from Google Forms</h2>
<p class="sub">In Google Forms, open <b>Responses</b>, choose <b>Download responses (.csv)</b>, then upload the file here. Columns are found from the question titles. People already in the database are left as they are, so importing twice is safe.</p>
<form class="new" method="post" action="/admin/import" id="importForm"><input type="hidden" name="token" value="%(token)s"><textarea name="csv" id="importCsv" hidden></textarea>
<label>Which form<select name="kind"><option value="reserve">Reserve a founding spot</option><option value="sheet">Get the Google Sheet</option></select></label>
<label>Responses file (CSV)<input id="importFile" type="file" accept=".csv,text/csv" required></label><button class="btn btn-primary btn-sm" type="submit">Import</button></form>
<script>
document.getElementById('importForm').addEventListener('submit', function (e) {
  var f = document.getElementById('importFile').files[0], form = this;
  if (!f || form.dataset.ready) return;
  e.preventDefault();
  var r = new FileReader();
  r.onload = function () { document.getElementById('importCsv').value = r.result; form.dataset.ready = '1'; form.submit(); };
  r.readAsText(f);
});
</script>
<h2>Founding spot reservations</h2>
<div class="wrap"><table><tr><th>Date</th><th>Email</th><th>Name</th><th>Studio</th><th>Game</th><th>People</th><th>Would pay</th><th>On Steam</th><th>Note</th><th></th></tr>%(res)s</table></div>
<h2>Google Sheet requests</h2>
<div class="wrap"><table><tr><th>Date</th><th>Email</th><th>Name</th><th>Studio</th><th>Updates</th><th></th></tr>%(sheetrows)s</table></div>
<h2>Dioba Sync licences</h2>
<p class="sub">Made for the earlier Google Sheet version of Sync. The web app will handle plans itself, so these are unused for now.</p>
<form class="new" method="post" action="/admin/licences/create"><input type="hidden" name="token" value="%(token)s">
<label>Email<input class="input" name="email" type="email" required></label><label>Studio<input class="input" name="studio"></label>
<label>Plan<select name="plan">%(plans)s</select></label><label>Expires (empty = never)<input class="input" name="expires_at" type="date"></label>
<label>Note<input class="input" name="note"></label><button class="btn btn-primary btn-sm" type="submit">Create licence</button></form>
<div class="wrap"><table><tr><th>Key</th><th>Email</th><th>Studio</th><th>Plan</th><th>Status</th><th>Expires</th><th>Sheets</th><th>Last check</th><th></th></tr>%(lic)s</table></div>
</main></div></body></html>""" % {
        'notice': ('<p class="notice%s" role="status">%s</p>' % (' warn' if warn else '', esc(notice))) if notice else '',
        'accounts': accounts_section(accounts, token, shown),
        'gate1': gate_row('"Yes" answers', g['yes'], '10', g['yes'] >= 10),
        'gate2': gate_row('Different studios among them', g['studios'], '7', g['studios'] >= 7),
        'total': g['reservations'], 'maybe': g['maybe'], 'steam': g['on_steam'], 'sheet': g['sheet'],
        'res': res_rows, 'events': event_rows, 'fb': fb_rows, 'sheetrows': sheet_rows, 'emails': email_rows, 'lic': lic_rows, 'token': esc(token), 'plans': plan_opts,
    }


# ---------------------------------------------------------------- HTTP

ERROR_TITLES = {400: "That didn't go through", 401: 'Sign in to continue', 403: "You can't do that here",
                404: "This page isn't here", 413: "That's too large", 429: 'Too many tries',
                500: 'Something went wrong', 503: 'Not available right now'}


def error_html(status, message, back='/'):
    """A branded error page, in the same design as the site's 404.html."""
    status = int(status)
    title = ERROR_TITLES.get(status, 'Something went wrong')
    buttons = '<a class="btn btn-primary" href="%s">%s</a>' % (esc(back), 'Go back' if back != '/' else 'Homepage')
    if back != '/':
        buttons += '<a class="btn" href="/">Homepage</a>'
    return ('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
            '<title>%s | Dioba</title><meta name="robots" content="noindex"><link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">'
            '<link rel="stylesheet" href="/assets/tokens.css"><style>.nf{padding:var(--s-9) 0;max-width:38rem}.nf .h1{margin:0 0 var(--s-4)}'
            '.nf .lead{margin-bottom:var(--s-6)}.nf .code{font-size:var(--t-small);color:var(--ink-soft);margin:0 0 var(--s-2);letter-spacing:.04em}'
            '.nf .actions{display:flex;flex-wrap:wrap;gap:var(--s-3)}@media (max-width:560px){.nf{padding:var(--s-7) 0}}</style></head>'
            '<body><div class="container"><header class="site-header"><a class="wordmark" href="/"><img src="/assets/logo.svg" alt="Dioba home" width="318" height="92"></a>'
            '<nav class="site-nav" aria-label="Main"><a class="nav-link" href="/sync.html">Dioba Sync</a><a class="nav-link" href="/#pricing">Pricing</a>'
            '<a class="nav-link" href="/calculator/">Calculator</a></nav></header>'
            '<main class="nf"><p class="code">Error %d</p><h1 class="h1">%s</h1><p class="lead">%s</p><div class="actions">%s</div></main>'
            '<footer class="site-footer"><div class="legal" style="border-top:none;padding-top:0"><p>Need help? Email <a href="mailto:hello@dioba.app">hello@dioba.app</a>.</p></div></footer>'
            '</div></body></html>') % (esc(title), status, esc(title), esc(message), buttons)


class App:
    def __init__(self, store, static_dir=None, trust_proxy=True):
        self.store = store
        self.static_dir = os.path.abspath(static_dir) if static_dir else None
        self.trust_proxy = trust_proxy
        self.signup_limit = RateLimit(8, 3600)       # sign-ups per IP per hour
        self.licence_limit = RateLimit(120, 3600)    # licence checks per IP per hour
        self.login_fail = RateLimit(10, 900)         # wrong admin passwords per IP per 15 minutes
        self.event_limit = RateLimit(EVENT_LIMIT, 3600)
        self.feedback_limit = RateLimit(5, 3600)     # feedback notes per IP per hour
        self.secret = store.get_setting('secret').encode()
        self.accounts = Accounts()
        self.auth_cache = {}                          # sha256(Authorization header) -> expiry, for correct passwords only
        self.auth_lock = threading.Lock()

    TOKEN_HOURS = 12

    def form_token(self, window=None):
        """The admin forms' token. It changes every 12 hours and whenever the password changes; the previous one
        still works, so a page left open for a while can still be submitted."""
        window = int(time.time() // (self.TOKEN_HOURS * 3600)) if window is None else window
        msg = ('admin-form|%d|%s' % (window, self.store.get_setting('admin_password') or '')).encode()
        return hmac.new(self.secret, msg, hashlib.sha256).hexdigest()

    def form_token_ok(self, token):
        now = int(time.time() // (self.TOKEN_HOURS * 3600))
        return any(hmac.compare_digest(token or '', self.form_token(w)) for w in (now, now - 1))

    def password_ok(self, header, stored):
        """Checks a Basic auth header. A correct one is remembered for 5 minutes (only a hash of it, in memory), so
        scrypt runs once per visit rather than on every click. Old password hashes are upgraded here."""
        key = hashlib.sha256((header + '|' + stored).encode()).hexdigest()
        now = time.time()
        with self.auth_lock:
            if self.auth_cache.get(key, 0) > now:
                return True
        try:
            user, _, pw = base64.b64decode(header[6:]).decode('utf-8').partition(':')
        except Exception:
            return False
        if user != 'admin' or not verify_password(pw, stored):
            return False
        if needs_rehash(stored):
            self.store.set_setting('admin_password', hash_password(pw))
            stored = self.store.get_setting('admin_password')
            key = hashlib.sha256((header + '|' + stored).encode()).hexdigest()
        with self.auth_lock:
            self.auth_cache = {k: t for k, t in self.auth_cache.items() if t > now}
            self.auth_cache[key] = now + 300
        return True


def make_handler(app):
    class Handler(BaseHTTPRequestHandler):
        server_version = 'dioba-api'
        sys_version = ''

        def log_message(self, fmt, *args):   # no IPs or form contents in logs
            sys.stderr.write('%s %s\n' % (self.command, self.path.split('?')[0]))

        # helpers
        def ip(self):
            if app.trust_proxy and self.client_address[0] in ('127.0.0.1', '::1'):
                return self.headers.get('X-Real-IP') or self.client_address[0]
            return self.client_address[0]

        def send(self, status, body, ctype='text/plain; charset=utf-8', headers=None):
            data = body.encode('utf-8') if isinstance(body, str) else body
            self.send_response(status)
            self.send_header('Content-Type', ctype)
            self.send_header('Content-Length', str(len(data)))
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Referrer-Policy', 'same-origin')
            for k, v in (headers or {}).items():
                self.send_header(k, v)
            self.end_headers()
            if self.command != 'HEAD':
                self.wfile.write(data)

        def json(self, status, obj):
            self.send(status, json.dumps(obj), 'application/json; charset=utf-8', {'Cache-Control': 'no-store'})

        def redirect(self, where):
            self.send(HTTPStatus.SEE_OTHER, '', headers={'Location': where, 'Cache-Control': 'no-store'})

        def wants_json(self):
            return 'application/json' in (self.headers.get('Accept') or '') or 'application/json' in (self.headers.get('Content-Type') or '')

        def body_fields(self, limit=MAX_BODY):
            n = int(self.headers.get('Content-Length') or 0)
            if n < 0 or n > limit:   # a negative length would make read() wait for the client to hang up
                raise ValueError('too large')
            raw = self.rfile.read(n).decode('utf-8', 'replace') if n else ''
            if 'application/json' in (self.headers.get('Content-Type') or ''):
                obj = json.loads(raw or '{}')
                if not isinstance(obj, dict):
                    raise ValueError('bad json')
                return {k: ('' if v is None else str(v)) for k, v in obj.items()}
            return {k: v[0] for k, v in urllib.parse.parse_qs(raw, keep_blank_values=True).items()}

        def error_page(self, status, message, back='/', headers=None):
            self.send(status, error_html(status, message, back), 'text/html; charset=utf-8', dict({'Cache-Control': 'no-store'}, **(headers or {})))

        def fail(self, status, message, back='/'):
            """An error: JSON for scripts (the forms' JavaScript, the sheet's licence check), a branded page for browsers."""
            browser = 'text/html' in (self.headers.get('Accept') or '')
            if self.wants_json() or (urllib.parse.urlparse(self.path).path.startswith('/api/') and not browser):
                return self.json(status, {'ok': False, 'error': message})
            return self.error_page(status, message, back)

        def safely(self, handler):
            """Runs a request; if anything crashes, logs it and answers with a branded error instead of dropping the connection."""
            try:
                handler()
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception:
                sys.stderr.write(traceback.format_exc())
                try:
                    self.fail(500, 'Something broke on our side. Please try again in a minute, or email hello@dioba.app.')
                except Exception:
                    pass

        # admin auth
        def admin_ok(self):
            stored = app.store.get_setting('admin_password')
            if not stored:
                self.error_page(503, 'The admin page is off. On the server, run: python3 dioba_api.py set-password')
                return False
            ip = self.ip()
            if app.login_fail.blocked(ip):
                self.error_page(429, 'Too many wrong passwords. Try again in 15 minutes.')
                return False
            auth = self.headers.get('Authorization') or ''
            if auth.startswith('Basic '):
                if app.password_ok(auth, stored):
                    return True
                app.login_fail.hit(ip)
            self.error_page(401, 'Sign in with the user name "admin" and your admin password.', headers={'WWW-Authenticate': 'Basic realm="Dioba admin", charset="UTF-8"'})
            return False

        def admin_headers(self):
            return {'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'"}

        def same_origin(self):
            origin = self.headers.get('Origin')
            if not origin:
                return True
            host = self.headers.get('X-Forwarded-Host') or self.headers.get('Host') or ''
            return urllib.parse.urlparse(origin).netloc == host

        # routes
        def do_HEAD(self):
            self.do_GET()

        def do_GET(self):
            self.safely(self.get)

        def do_POST(self):
            self.safely(self.post)

        def get(self):
            path = urllib.parse.urlparse(self.path).path
            if path == '/api/health':
                return self.send(HTTPStatus.OK, 'ok')
            if path in ('/admin', '/admin/'):
                if not self.admin_ok():
                    return
                q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                notice = {'imported': 'Imported %s new answer(s). %s were already in the database, %s row(s) had no usable email.' % (
                              q.get('n', ['0'])[0], q.get('dup', ['0'])[0], q.get('skip', ['0'])[0]),
                          'deleted': 'The answers were deleted.', 'feedback': 'The note was deleted.', 'created': 'Licence created: ' + (q.get('key', [''])[0]),
                          'revoked': 'The licence is revoked.', 'restored': 'The licence is active again.'}.get(q.get('done', [''])[0], '')
                return self.admin_render(notice)
            if path == '/admin/export.csv':
                if not self.admin_ok():
                    return
                return self.send(HTTPStatus.OK, export_csv(app.store), 'text/csv; charset=utf-8',
                                 dict(self.admin_headers(), **{'Content-Disposition': 'attachment; filename="dioba-signups.csv"'}))
            if app.static_dir:
                return self.static(path)
            self.fail(404, 'The link may be old or mistyped.')

        def post(self):
            path = urllib.parse.urlparse(self.path).path
            try:
                if path == '/api/signup':
                    return self.signup()
                if path == '/api/licence/check':
                    return self.licence_check()
                if path == '/api/event':
                    return self.event()
                if path == '/api/feedback':
                    return self.feedback()
                if path.startswith('/admin/'):
                    return self.admin_post(path)
            except ValueError:
                return self.fail(400, 'That request was incomplete or too large. Please try again.')
            self.fail(404, 'The link may be old or mistyped.')

        def signup(self):
            f = self.body_fields()
            back = '/sheet.html' if f.get('kind') == 'sheet' else '/reserve.html'
            if not app.signup_limit.hit(self.ip()):
                msg = 'Too many sign-ups from your connection. Please try again in an hour, or email hello@dioba.app.'
                return self.json(429, {'ok': False, 'error': msg}) if self.wants_json() else self.error_page(429, msg, back)
            s, err = parse_signup(f)
            if err == 'spam':   # look like success so bots don't learn anything
                return self.json(200, {'ok': True}) if self.wants_json() else self.redirect('/thanks.html?for=' + ('sheet' if f.get('kind') == 'sheet' else 'reserve'))
            if err:
                return self.json(400, {'ok': False, 'error': err}) if self.wants_json() else self.error_page(400, err, back)
            result = app.store.save_signup(s)
            if self.wants_json():
                return self.json(200, {'ok': True, 'result': result})
            self.redirect('/thanks.html?for=' + s['kind'])

        def event(self):
            name = self.body_fields().get('name', '')
            if name in EVENTS and app.event_limit.hit(self.ip()):
                app.store.add_event(name)
            self.send(HTTPStatus.NO_CONTENT, '', headers={'Cache-Control': 'no-store'})

        def feedback(self):
            f = self.body_fields()
            page = f.get('page', '') if f.get('page', '') in FEEDBACK_PAGES else 'calculator'
            back = FEEDBACK_PAGES[page]
            done = lambda: self.json(200, {'ok': True}) if self.wants_json() else self.redirect(back + '?thanks=1#ask')
            if not app.feedback_limit.hit(self.ip()):
                msg = 'Thanks, that is plenty for now. Please try again in an hour, or email hello@dioba.app.'
                return self.json(429, {'ok': False, 'error': msg}) if self.wants_json() else self.error_page(429, msg, back)
            if (f.get('website') or '').strip():   # honeypot: look like success
                return done()
            text = (f.get('text') or '').replace('\r\n', '\n').strip()
            if not text or len(text) > FEEDBACK_MAX:
                msg = 'Write a few words (up to %d characters).' % FEEDBACK_MAX
                return self.json(400, {'ok': False, 'error': msg}) if self.wants_json() else self.error_page(400, msg, back)
            app.store.add_feedback(page, text)
            done()

        def licence_check(self):
            if not app.licence_limit.hit(self.ip()):
                return self.json(429, {'valid': False, 'reason': 'rate_limited'})
            f = self.body_fields()
            key = (f.get('key') or '').strip().upper()
            sheet = (f.get('sheet') or '').strip()
            if not re.match(r'^DIOBA(-[A-Z0-9]{4}){4}$', key) or not re.match(r'^[A-Za-z0-9_-]{10,100}$', sheet):
                return self.json(400, {'valid': False, 'reason': 'bad_request'})
            self.json(200, app.store.check_licence(key, sheet))

        def admin_render(self, notice='', shown=None, warn=False):
            overview = app.accounts.overview()
            if warn and overview == notice:   # the same problem: say it once, in the accounts section
                notice = ''
            page = admin_page(app.store, app.form_token(), notice, overview, shown, warn)
            return self.send(HTTPStatus.OK, page, 'text/html; charset=utf-8', self.admin_headers())

        def accounts_post(self, path, f):
            """The Dioba Sync account buttons. The page is shown again straight away (no redirect), so login links never go in a URL."""
            what = path[len('/admin/accounts/'):]
            try:
                if what == 'add':
                    r = app.accounts.call('POST', '/internal/accounts', {
                        'name': clean(f.get('name'), 80), 'email': clean(f.get('email'), 254), 'sample_email': clean(f.get('sample_email'), 254),
                        'test': bool(f.get('test')), 'sample': bool(f.get('sample')), 'invite': bool(f.get('invite'))})
                    return self.admin_render(r.get('message', 'Done.'))
                if what == 'delete-tests':
                    return self.admin_render(app.accounts.call('POST', '/internal/tests/delete').get('message', 'Done.'))
                if what in ('link', 'invite', 'delete') and re.match(r'^\d{1,9}$', f.get('id', '')):
                    r = app.accounts.call('POST', '/internal/accounts/%s/%s' % (f['id'], what), {'confirm': f.get('confirm', '')})
                    if what == 'link':
                        return self.admin_render('', shown=r)
                    return self.admin_render(r.get('message', 'Done.'))
            except AccountsError as e:
                return self.admin_render(str(e), warn=True)
            return self.fail(404, 'The link may be old or mistyped.', '/admin')

        def admin_post(self, path):
            if not self.admin_ok():
                return
            f = self.body_fields(MAX_IMPORT if path == '/admin/import' else MAX_BODY)
            if not self.same_origin() or not app.form_token_ok(f.get('token', '')):
                return self.error_page(403, 'The form expired. Reload the admin page and try again.', '/admin')
            if path == '/admin/import':
                kind = f.get('kind', '')
                if kind not in KINDS:
                    return self.error_page(400, 'Choose which form the file came from.', '/admin')
                rows, skipped = google_forms_rows(f.get('csv', ''), kind)
                added = sum(1 for s, t in rows if app.store.import_signup(s, t))
                return self.redirect('/admin?done=imported&n=%d&dup=%d&skip=%d' % (added, len(rows) - added, skipped))
            if path.startswith('/admin/accounts/'):
                return self.accounts_post(path, f)
            if path == '/admin/feedback/delete':
                app.store.delete_feedback(int(f.get('id') or 0))
                return self.redirect('/admin?done=feedback#feedback')
            if path == '/admin/signups/delete':
                app.store.delete_signup(int(f.get('id') or 0))
                return self.redirect('/admin?done=deleted')
            if path == '/admin/licences/create':
                email = clean(f.get('email'), 254).lower()
                plan = f.get('plan', '')
                exp = f.get('expires_at', '')
                if not EMAIL_RE.match(email) or plan not in PLANS or (exp and not re.match(r'^\d{4}-\d{2}-\d{2}$', exp)):
                    return self.error_page(400, 'Check the email, plan and expiry date.', '/admin')
                key = app.store.create_licence(email, clean(f.get('studio'), 120), plan, exp, clean(f.get('note'), 500))
                return self.redirect('/admin?done=created&key=' + urllib.parse.quote(key))
            if path in ('/admin/licences/revoke', '/admin/licences/restore'):
                revoke = path.endswith('revoke')
                app.store.set_licence_status(f.get('key', ''), 'revoked' if revoke else 'active')
                return self.redirect('/admin?done=' + ('revoked' if revoke else 'restored'))
            self.fail(404, 'The link may be old or mistyped.')

        def static(self, path):
            rel = urllib.parse.unquote(path).lstrip('/')
            if rel == '' or rel.endswith('/'):
                rel += 'index.html'
            full = os.path.abspath(os.path.join(app.static_dir, rel))
            if not full.startswith(app.static_dir + os.sep) or not os.path.isfile(full):
                return self.fail(404, 'The link may be old or mistyped.')
            ctype = mimetypes.guess_type(full)[0] or 'application/octet-stream'
            if ctype.startswith('text/') or ctype in ('application/javascript', 'application/json', 'image/svg+xml'):
                ctype += '; charset=utf-8'
            with open(full, 'rb') as fh:
                self.send(HTTPStatus.OK, fh.read(), ctype)

    return Handler


def export_csv(store):
    out = io.StringIO()
    w = csv.writer(out)
    cols = ['kind', 'created_at', 'updated_at', 'email', 'name', 'studio', 'game', 'on_steam', 'team_size', 'pay99', 'updates', 'note']
    w.writerow(cols)
    for r in store.signups():
        w.writerow([csv_cell(r[c]) for c in cols])
    return '﻿' + out.getvalue()


def make_server(db, host='127.0.0.1', port=8787, static_dir=None):
    app = App(Store(db), static_dir)
    srv = ThreadingHTTPServer((host, port), make_handler(app))
    srv.daemon_threads = True
    return srv, app


def main(argv=None):
    p = argparse.ArgumentParser(description='dioba.app API')
    sub = p.add_subparsers(dest='cmd', required=True)
    s = sub.add_parser('serve'); s.add_argument('--host', default='127.0.0.1'); s.add_argument('--port', type=int, default=8787)
    s.add_argument('--db', default=DEFAULT_DB); s.add_argument('--static', default=None)
    pw = sub.add_parser('set-password'); pw.add_argument('--db', default=DEFAULT_DB)
    ex = sub.add_parser('export'); ex.add_argument('--db', default=DEFAULT_DB)
    a = p.parse_args(argv)

    if a.cmd == 'set-password':
        store = Store(a.db)
        first = getpass.getpass('New admin password (12+ characters): ')
        if len(first) < 12:
            sys.exit('Use at least 12 characters.')
        if getpass.getpass('Again: ') != first:
            sys.exit('The two passwords differ. Nothing was changed.')
        store.set_setting('admin_password', hash_password(first))
        print('Admin password set. Sign in at https://dioba.app/admin as "admin".')
        return
    if a.cmd == 'export':
        sys.stdout.write(export_csv(Store(a.db)))
        return
    srv, _ = make_server(a.db, a.host, a.port, a.static)
    print('dioba-api listening on http://%s:%d (database %s)' % (a.host, a.port, a.db), flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
