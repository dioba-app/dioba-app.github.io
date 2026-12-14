"""Tests for server/dioba_api.py against a real server on a random port. Run: python3 tests/api_test.py"""
import base64
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
from html import unescape as html_unescape

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'server'))
import dioba_api  # noqa: E402

SITE = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


opener = urllib.request.build_opener(NoRedirect)


class ApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.db = os.path.join(cls.tmp.name, 'test.db')
        cls.srv, cls.app = dioba_api.make_server(cls.db, port=0, static_dir=SITE)
        cls.base = 'http://127.0.0.1:%d' % cls.srv.server_address[1]
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.ip_n = 0

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()
        cls.tmp.cleanup()

    def ip(self):
        ApiTest.ip_n += 1
        return '10.0.0.%d' % ApiTest.ip_n

    def req(self, method, path, data=None, json_body=None, headers=None, ip=None, auth=None):
        h = {'X-Real-IP': ip or self.ip()}
        h.update(headers or {})
        body = None
        if json_body is not None:
            body = json.dumps(json_body).encode()
            h.setdefault('Content-Type', 'application/json')
            h.setdefault('Accept', 'application/json')
        elif data is not None:
            body = (data if isinstance(data, bytes) else urllib.parse.urlencode(data).encode())
            h.setdefault('Content-Type', 'application/x-www-form-urlencoded')
        if auth:
            h['Authorization'] = 'Basic ' + base64.b64encode(auth.encode()).decode()
        r = urllib.request.Request(self.base + path, data=body, headers=h, method=method)
        try:
            resp = opener.open(r, timeout=10)
            return resp.status, resp.read().decode('utf-8'), dict(resp.headers)
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode('utf-8'), dict(e.headers)

    def reserve(self, email, studio='Moth Games', pay='yes', **extra):
        b = {'kind': 'reserve', 'email': email, 'studio': studio, 'pay99': pay}
        b.update(extra)
        return self.req('POST', '/api/signup', json_body=b)

    # ------------------------------------------------------------ sign-ups

    def test_01_health_and_static(self):
        self.assertEqual(self.req('GET', '/api/health')[:2], (200, 'ok'))
        s, body, h = self.req('GET', '/reserve.html')
        self.assertEqual(s, 200)
        self.assertIn('Reserve a founding spot', body)
        self.assertEqual(self.req('GET', '/../server/dioba_api.py')[0], 404)
        self.assertEqual(self.req('GET', '/%2e%2e/%2e%2e/etc/passwd')[0], 404)

    def test_02_reserve_is_stored_and_updates_instead_of_duplicating(self):
        s, body, _ = self.reserve('Ana@Example.com', on_steam='yes', team_size='4', note='Hi')
        self.assertEqual(s, 200)
        self.assertEqual(json.loads(body), {'ok': True, 'result': 'new'})
        s, body, _ = self.reserve('ana@example.com', pay='maybe')
        self.assertEqual(json.loads(body)['result'], 'updated')
        rows = self.app.store.signups('reserve')
        ana = [r for r in rows if r['email'] == 'ana@example.com']
        self.assertEqual(len(ana), 1)
        self.assertEqual(ana[0]['pay99'], 'maybe')

    def test_03_validation(self):
        for body, msg in [({'kind': 'reserve', 'email': 'not-an-email', 'studio': 'X', 'pay99': 'yes'}, 'valid email'),
                          ({'kind': 'reserve', 'email': 'a@b.co', 'pay99': 'yes'}, 'studio'),
                          ({'kind': 'reserve', 'email': 'a@b.co', 'studio': 'X'}, 'paying'),
                          ({'kind': 'reserve', 'email': 'a@b.co', 'studio': 'X', 'pay99': 'yes', 'team_size': 'four'}, 'number'),
                          ({'kind': 'admin', 'email': 'a@b.co'}, 'Unknown form')]:
            s, out, _ = self.req('POST', '/api/signup', json_body=body)
            self.assertEqual(s, 400, body)
            self.assertIn(msg, json.loads(out)['error'])

    def test_04_honeypot_looks_like_success_but_saves_nothing(self):
        before = len(self.app.store.signups())
        s, out, _ = self.req('POST', '/api/signup', json_body={'kind': 'sheet', 'email': 'bot@spam.com', 'website': 'http://spam'})
        self.assertEqual((s, json.loads(out)['ok']), (200, True))
        self.assertEqual(len(self.app.store.signups()), before)

    def test_05_plain_form_post_redirects_to_thanks(self):
        s, _, h = self.req('POST', '/api/signup', data={'kind': 'sheet', 'email': 'ivo@example.com', 'updates': '1'})
        self.assertEqual(s, 303)
        self.assertEqual(h['Location'], '/thanks.html?for=sheet')
        row = [r for r in self.app.store.signups('sheet') if r['email'] == 'ivo@example.com'][0]
        self.assertEqual(row['updates'], 1)
        s, body, _ = self.req('POST', '/api/signup', data={'kind': 'reserve', 'email': 'x'})
        self.assertEqual(s, 400)
        self.assertIn('valid email', body)
        self.assertIn('/reserve.html', body)

    def test_06_rate_limit_per_ip(self):
        ip = self.ip()
        codes = [self.req('POST', '/api/signup', json_body={'kind': 'sheet', 'email': 'r%d@example.com' % i}, ip=ip)[0] for i in range(10)]
        self.assertEqual(codes[:8], [200] * 8)
        self.assertEqual(codes[8:], [429, 429])

    def test_07_bad_and_oversized_bodies(self):
        self.assertEqual(self.req('POST', '/api/signup', data=b'{not json', headers={'Content-Type': 'application/json'})[0], 400)
        self.assertEqual(self.req('POST', '/api/signup', data=b'x' * (dioba_api.MAX_BODY + 1))[0], 400)

    def test_08_errors_are_branded_pages_for_people_and_json_for_the_api(self):
        s, body, h = self.req('GET', '/no-such-page')
        self.assertEqual(s, 404)
        self.assertIn('text/html', h['Content-Type'])
        self.assertIn("This page isn&#x27;t here", body)
        self.assertIn('/assets/logo.svg', body)
        s, body, h = self.req('POST', '/api/no-such-thing', data={'a': '1'})
        self.assertEqual(s, 404)
        self.assertFalse(json.loads(body)['ok'])
        s, body, _ = self.req('POST', '/api/signup', data=b'x' * (dioba_api.MAX_BODY + 1))
        self.assertEqual(s, 400)
        self.assertIn('incomplete or too large', json.loads(body)['error'])

    def test_09_a_crash_answers_with_a_branded_error_not_a_dropped_connection(self):
        real = self.app.store.save_signup
        self.app.store.save_signup = lambda s: 1 / 0
        old_err, sys.stderr = sys.stderr, open(os.devnull, 'w')
        try:
            s, body, _ = self.reserve('crash@example.com')
            self.assertEqual(s, 500)
            self.assertIn('Something broke on our side', json.loads(body)['error'])
            s, body, h = self.req('POST', '/api/signup', data={'kind': 'reserve', 'email': 'crash@example.com', 'studio': 'X', 'pay99': 'yes'},
                                  headers={'Accept': 'text/html,application/xhtml+xml'})   # a browser posting the form without JavaScript
            self.assertEqual(s, 500)
            self.assertIn('text/html', h['Content-Type'])
            self.assertIn('Something went wrong', body)
        finally:
            sys.stderr.close()
            sys.stderr = old_err
            self.app.store.save_signup = real

    # ------------------------------------------------------------ admin

    def test_10_admin_is_off_until_a_password_is_set(self):
        self.assertEqual(self.req('GET', '/admin')[0], 503)

    def test_11_admin_login_gate_and_lockout(self):
        self.app.store.set_setting('admin_password', dioba_api.hash_password('correct horse battery'))
        s, body, h = self.req('GET', '/admin')
        self.assertEqual(s, 401)
        self.assertIn('Basic realm=', h['WWW-Authenticate'])
        self.assertIn('Sign in to continue', body)
        self.assertIn('Basic', h['WWW-Authenticate'])
        self.assertEqual(self.req('GET', '/admin', auth='admin:wrong')[0], 401)
        # gate numbers: 3 studios say yes (2 rows from the same studio), 1 maybe
        self.reserve('g1@example.com', studio='Alpha'); self.reserve('g2@example.com', studio='alpha ')
        self.reserve('g3@example.com', studio='Beta'); self.reserve('g4@example.com', studio='Gamma', pay='maybe')
        g = self.app.store.gate()
        s, body, h = self.req('GET', '/admin', auth='admin:correct horse battery')
        self.assertEqual(s, 200)
        self.assertEqual(h['Cache-Control'], 'no-store')
        self.assertIn('&quot;Yes&quot; answers', body)
        self.assertIn('<td class="n">%d</td>' % g['yes'], body)
        self.assertIn('<td class="n">%d</td>' % g['studios'], body)
        # lockout after 10 wrong passwords from one address
        ip = self.ip()
        for _ in range(10):
            self.req('GET', '/admin', auth='admin:nope', ip=ip)
        self.assertEqual(self.req('GET', '/admin', auth='admin:correct horse battery', ip=ip)[0], 429)

    def test_12_gate_counts_studios_once(self):
        store = dioba_api.Store(os.path.join(self.tmp.name, 'gate.db'))
        for i, studio in enumerate(['Alpha', 'alpha ', 'Beta', '']):
            store.save_signup({'kind': 'reserve', 'email': 'p%d@x.com' % i, 'name': '', 'studio': studio.strip(), 'game': '',
                               'on_steam': 'yes', 'team_size': '', 'pay99': 'yes', 'note': '', 'updates': 1})
        g = store.gate()
        self.assertEqual((g['yes'], g['studios'], g['on_steam']), (4, 3, 4))

    def test_13_admin_forms_need_the_token(self):
        self.app.store.set_setting('admin_password', dioba_api.hash_password('correct horse battery'))
        auth = 'admin:correct horse battery'
        self.reserve('delete.me@example.com')
        sid = [r for r in self.app.store.signups() if r['email'] == 'delete.me@example.com'][0]['id']
        self.assertEqual(self.req('POST', '/admin/signups/delete', data={'id': sid}, auth=auth)[0], 403)
        self.assertEqual(self.req('POST', '/admin/signups/delete', data={'id': sid, 'token': self.app.form_token()}, auth=auth,
                                  headers={'Origin': 'https://evil.example'})[0], 403)
        s, _, h = self.req('POST', '/admin/signups/delete', data={'id': sid, 'token': self.app.form_token()}, auth=auth)
        self.assertEqual((s, h['Location']), (303, '/admin?done=deleted'))
        self.assertFalse([r for r in self.app.store.signups() if r['email'] == 'delete.me@example.com'])
        self.assertEqual(self.req('POST', '/admin/signups/delete', data={'id': 1, 'token': self.app.form_token()})[0], 401)

    def test_14_export_csv_is_formula_safe(self):
        self.app.store.set_setting('admin_password', dioba_api.hash_password('correct horse battery'))
        self.req('POST', '/api/signup', json_body={'kind': 'sheet', 'email': 'csv@example.com', 'name': '=HYPERLINK("x")'})
        s, body, h = self.req('GET', '/admin/export.csv', auth='admin:correct horse battery')
        self.assertEqual(s, 200)
        self.assertIn('attachment', h['Content-Disposition'])
        self.assertIn('\'=HYPERLINK', body)
        self.assertNotIn(',=HYPERLINK', body)

    def test_15_admin_page_escapes_what_people_typed(self):
        self.app.store.set_setting('admin_password', dioba_api.hash_password('correct horse battery'))
        self.reserve('xss@example.com', studio='<script>alert(1)</script>', note='"><img src=x onerror=alert(1)>')
        body = self.req('GET', '/admin', auth='admin:correct horse battery')[1]
        self.assertNotIn('<script>alert(1)</script>', body)
        self.assertNotIn('<img src=x', body)
        self.assertIn('&lt;script&gt;', body)

    # ------------------------------------------------------------ licences

    def test_20_licences_create_check_revoke_expire(self):
        self.app.store.set_setting('admin_password', dioba_api.hash_password('correct horse battery'))
        auth, tok = 'admin:correct horse battery', self.app.form_token()
        s, _, h = self.req('POST', '/admin/licences/create', data={'token': tok, 'email': 'studio@example.com', 'studio': 'Moth', 'plan': 'founding', 'expires_at': ''}, auth=auth)
        self.assertEqual(s, 303)
        key = urllib.parse.unquote(re.search(r'key=([^&]+)', h['Location']).group(1))
        self.assertRegex(key, r'^DIOBA(-[A-HJ-NP-Z2-9]{4}){4}$')
        sheet = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'
        s, out, _ = self.req('POST', '/api/licence/check', json_body={'key': key.lower(), 'sheet': sheet})
        self.assertEqual(json.loads(out), {'valid': True, 'plan': 'founding', 'expires_at': ''})
        self.req('POST', '/api/licence/check', json_body={'key': key, 'sheet': sheet})
        lic = [l for l in self.app.store.licences() if l['key'] == key][0]
        self.assertEqual(lic['sheets'], 1)
        self.req('POST', '/admin/licences/revoke', data={'token': tok, 'key': key}, auth=auth)
        self.assertEqual(json.loads(self.req('POST', '/api/licence/check', json_body={'key': key, 'sheet': sheet})[1]), {'valid': False, 'reason': 'revoked'})
        self.req('POST', '/admin/licences/restore', data={'token': tok, 'key': key}, auth=auth)
        self.assertTrue(json.loads(self.req('POST', '/api/licence/check', json_body={'key': key, 'sheet': sheet})[1])['valid'])
        old = self.app.store.create_licence('old@example.com', '', 'indie', '2020-01-01', '')
        self.assertEqual(json.loads(self.req('POST', '/api/licence/check', json_body={'key': old, 'sheet': sheet})[1])['reason'], 'expired')
        self.assertEqual(json.loads(self.req('POST', '/api/licence/check', json_body={'key': 'DIOBA-AAAA-AAAA-AAAA-AAAA', 'sheet': sheet})[1])['reason'], 'unknown')
        self.assertEqual(self.req('POST', '/api/licence/check', json_body={'key': 'nope', 'sheet': sheet})[0], 400)
        self.assertEqual(self.req('POST', '/admin/licences/create', data={'token': tok, 'email': 'bad', 'plan': 'founding'}, auth=auth)[0], 400)
        body = self.req('GET', '/admin', auth=auth)[1]
        self.assertIn(key, body)

    # ------------------------------------------------------------ Google Forms import

    FORMS_CSV = ('Timestamp,Email address,Your name,Studio or team name,Game (name or Steam link),'
                 'Is your game earning on Steam?,How many people are on your revenue share?,'
                 '"Would you pay €99 a year, locked for life?",What engine do you use?\n'
                 '11/24/2026 21:41:03,Old.Yes@Example.com,Mia,Lantern Works,Moth Tale,Yes,4 people,"Yes, sign me up",Godot\n'
                 '11/25/2026 9:02:11,old.maybe@example.com,,Fen Studio,,Not yet,3,Maybe,\n'
                 '11/26/2026 10:00:00,not an email,,X,,,,Yes,\n'
                 '11/27/2026 12:00:00,keep.me@example.com,Changed,Changed Studio,,Yes,2,No,\n')

    def test_30_google_forms_csv_is_read_from_question_titles(self):
        rows, skipped = dioba_api.google_forms_rows(self.FORMS_CSV, 'reserve')
        self.assertEqual(skipped, 1)
        s, t = rows[0]
        self.assertEqual((s['email'], s['name'], s['studio'], s['game']), ('old.yes@example.com', 'Mia', 'Lantern Works', 'Moth Tale'))
        self.assertEqual((s['on_steam'], s['team_size'], s['pay99']), ('yes', '4', 'yes'))
        self.assertEqual(t, '2026-11-24T00:00:00Z')
        self.assertIn('What engine do you use?: Godot', s['note'])
        self.assertEqual((rows[1][0]['on_steam'], rows[1][0]['pay99']), ('soon', 'maybe'))
        self.assertEqual(dioba_api._form_date('24.11.2026 21:41'), '2026-11-24T00:00:00Z')
        self.assertEqual(dioba_api._form_date('2026/11/24 9:41:03 PM'), '2026-11-24T00:00:00Z')
        sheet, _ = dioba_api.google_forms_rows('Timestamp,Email address\n11/20/2026 8:00:00,a@b.co\n', 'sheet')
        self.assertEqual((sheet[0][0]['kind'], sheet[0][0]['updates']), ('sheet', 1))

    def test_31_import_through_admin_keeps_existing_people(self):
        self.app.store.set_setting('admin_password', dioba_api.hash_password('correct horse battery'))
        auth, tok = 'admin:correct horse battery', self.app.form_token()
        self.reserve('keep.me@example.com', studio='Kept Studio', pay='yes')
        s, _, h = self.req('POST', '/admin/import', data={'token': tok, 'kind': 'reserve', 'csv': self.FORMS_CSV}, auth=auth)
        self.assertEqual(s, 303)
        self.assertEqual(h['Location'], '/admin?done=imported&n=2&dup=1&skip=1')
        rows = {r['email']: r for r in self.app.store.signups('reserve')}
        self.assertEqual(rows['keep.me@example.com']['studio'], 'Kept Studio')
        self.assertEqual(rows['old.yes@example.com']['created_at'], '2026-11-24T00:00:00Z')
        s, _, h = self.req('POST', '/admin/import', data={'token': tok, 'kind': 'reserve', 'csv': self.FORMS_CSV}, auth=auth)
        self.assertEqual(h['Location'], '/admin?done=imported&n=0&dup=3&skip=1')
        body = self.req('GET', '/admin?done=imported&n=2&dup=1&skip=1', auth=auth)[1]
        self.assertIn('Imported 2 new answer(s)', body)
        self.assertIn('Import from Google Forms', body)
        self.assertEqual(self.req('POST', '/admin/import', data={'kind': 'reserve', 'csv': self.FORMS_CSV}, auth=auth)[0], 403)
        self.assertEqual(self.req('POST', '/admin/import', data={'token': tok, 'kind': 'reserve', 'csv': self.FORMS_CSV})[0], 401)

    def test_32_admin_email_helper_lists_yes_people_in_bcc(self):
        self.app.store.set_setting('admin_password', dioba_api.hash_password('correct horse battery'))
        self.reserve('bcc.one@example.com', studio='One', pay='yes')
        self.reserve('bcc.two@example.com', studio='Two', pay='yes', on_steam='yes')
        body = self.req('GET', '/admin', auth='admin:correct horse battery')[1]
        self.assertIn('Email the people who reserved', body)
        m = re.search(r'href="(mailto:\?bcc=[^"]+)"', body)
        self.assertIsNotNone(m)
        link = html_unescape(m.group(1))
        q = urllib.parse.parse_qs(link.split('?', 1)[1])
        bcc = q['bcc'][0].split(',')
        self.assertIn('bcc.one@example.com', bcc)
        self.assertIn('bcc.two@example.com', bcc)
        self.assertIn('Is your game earning on Steam now?', q['body'][0])
        self.assertNotIn('maybe', ','.join(bcc))

    # ------------------------------------------------------------ calculator counters and feedback

    def test_40_events_are_counted_per_day_without_anything_about_the_visitor(self):
        for _ in range(3):
            s, _, _ = self.req('POST', '/api/event', data={'name': 'calc_print'})
            self.assertEqual(s, 204)
        self.req('POST', '/api/event', data={'name': 'calc_start'})
        self.assertEqual(self.req('POST', '/api/event', data={'name': 'made_up'})[0], 204)   # ignored, not an error
        c = self.app.store.event_counts()
        self.assertEqual(c['calc_print'], (3, 3))
        self.assertEqual(c['calc_start'], (1, 1))
        self.assertNotIn('made_up', c)
        with self.app.store.db() as db:
            cols = [r[1] for r in db.execute('PRAGMA table_info(events)')]
        self.assertEqual(cols, ['day', 'name', 'count'])   # no IP, no time, no id

    def test_41_events_are_capped_per_address(self):
        ip = self.ip()
        before = self.app.store.event_counts().get('steam_used', (0, 0))[0]
        for _ in range(dioba_api.EVENT_LIMIT + 10):
            self.req('POST', '/api/event', data={'name': 'steam_used'}, ip=ip)
        self.assertEqual(self.app.store.event_counts()['steam_used'][0] - before, dioba_api.EVENT_LIMIT)

    def test_42_feedback_is_stored_and_shown_escaped_on_admin(self):
        s, out, _ = self.req('POST', '/api/feedback', json_body={'page': 'calculator', 'text': 'Needs <b>Epic</b> store reports'})
        self.assertEqual((s, json.loads(out)['ok']), (200, True))
        rows = self.app.store.feedback()
        self.assertEqual((rows[0]['page'], rows[0]['text']), ('calculator', 'Needs <b>Epic</b> store reports'))
        self.app.store.set_setting('admin_password', dioba_api.hash_password('correct horse battery'))
        _, page, _ = self.req('GET', '/admin', auth='admin:correct horse battery')
        self.assertIn('Needs &lt;b&gt;Epic&lt;/b&gt; store reports', page)
        self.assertIn('Calculator activity', page)

    def test_43_feedback_validation_honeypot_and_plain_post(self):
        n = len(self.app.store.feedback())
        self.assertEqual(self.req('POST', '/api/feedback', json_body={'page': 'calculator', 'text': ' '})[0], 400)
        self.assertEqual(self.req('POST', '/api/feedback', json_body={'page': 'calculator', 'text': 'x' * 2001})[0], 400)
        s, out, _ = self.req('POST', '/api/feedback', json_body={'page': 'calculator', 'text': 'buy pills', 'website': 'http://spam'})
        self.assertEqual((s, json.loads(out)['ok']), (200, True))
        self.assertEqual(len(self.app.store.feedback()), n)
        s, _, h = self.req('POST', '/api/feedback', data={'page': 'steam-payout', 'text': 'Show it in euros'})
        self.assertEqual((s, h['Location']), (303, '/tools/steam-payout/?thanks=1#ask'))
        s, _, h = self.req('POST', '/api/feedback', data={'page': 'nope', 'text': 'Hello there'})
        self.assertEqual((s, h['Location']), (303, '/calculator/?thanks=1#ask'))
        self.assertEqual(self.app.store.feedback()[0]['page'], 'calculator')

    def test_44_feedback_rate_limit_and_admin_delete(self):
        ip = self.ip()
        codes = [self.req('POST', '/api/feedback', json_body={'page': 'calculator', 'text': 'note %d' % i}, ip=ip)[0] for i in range(7)]
        self.assertEqual(codes, [200] * 5 + [429, 429])
        self.app.store.set_setting('admin_password', dioba_api.hash_password('correct horse battery'))
        fid = self.app.store.feedback()[0]['id']
        s, _, h = self.req('POST', '/admin/feedback/delete', data={'id': fid, 'token': self.app.form_token()}, auth='admin:correct horse battery')
        self.assertEqual((s, h['Location']), (303, '/admin?done=feedback#feedback'))
        self.assertNotIn(fid, [r['id'] for r in self.app.store.feedback()])

    def test_45_negative_content_length_is_refused_at_once(self):
        # read(-1) would wait for the client to hang up, holding a thread; nginx refuses these too, this is the second lock
        s = socket.create_connection(self.srv.server_address, timeout=3)
        s.sendall(b'POST /api/feedback HTTP/1.1\r\nHost: dioba.app\r\nContent-Type: application/json\r\nContent-Length: -1\r\n\r\n')
        self.assertIn(b' 400 ', s.recv(200))
        s.close()

    def test_21_passwords_hash_and_verify(self):
        h = dioba_api.hash_password('secret-password-1')
        self.assertTrue(h.startswith('scrypt$32768$8$1$'))
        self.assertTrue(dioba_api.verify_password('secret-password-1', h))
        self.assertFalse(dioba_api.verify_password('secret-password-2', h))
        self.assertFalse(dioba_api.verify_password('x', 'garbage'))
        self.assertFalse(dioba_api.needs_rehash(h))

    def test_22_old_pbkdf2_password_still_works_and_is_upgraded(self):
        import hashlib as hl
        salt = b'0123456789abcdef'
        old = 'pbkdf2_sha256$310000$%s$%s' % (base64.b64encode(salt).decode(),
                                             base64.b64encode(hl.pbkdf2_hmac('sha256', b'old password 123', salt, 310000)).decode())
        self.assertTrue(dioba_api.verify_password('old password 123', old))
        self.assertTrue(dioba_api.needs_rehash(old))
        self.app.store.set_setting('admin_password', old)
        self.app.auth_cache.clear()
        self.assertEqual(self.req('GET', '/admin', auth='admin:old password 123')[0], 200)
        new = self.app.store.get_setting('admin_password')
        self.assertTrue(new.startswith('scrypt$'))
        self.assertTrue(dioba_api.verify_password('old password 123', new))
        self.assertEqual(self.req('GET', '/admin', auth='admin:old password 123')[0], 200)
        self.assertEqual(self.req('GET', '/admin', auth='admin:wrong password')[0], 401)

    def test_23_form_token_changes_with_time_and_password(self):
        self.app.store.set_setting('admin_password', dioba_api.hash_password('correct horse battery'))
        tok = self.app.form_token()
        now = int(time.time() // (self.app.TOKEN_HOURS * 3600))
        self.assertTrue(self.app.form_token_ok(tok))
        self.assertTrue(self.app.form_token_ok(self.app.form_token(now - 1)))        # a page left open still works
        self.assertFalse(self.app.form_token_ok(self.app.form_token(now - 2)))       # an old one doesn't
        self.assertFalse(self.app.form_token_ok(''))
        self.app.store.set_setting('admin_password', dioba_api.hash_password('a different password'))
        self.assertFalse(self.app.form_token_ok(tok))                                # a new password retires old forms


    # ------------------------------------------------------------ Dioba Sync accounts (needs Node.js)

    def test_40_accounts_without_the_web_app_show_what_to_do(self):
        self.app.store.set_setting('admin_password', dioba_api.hash_password('correct horse battery'))
        auth = 'admin:correct horse battery'
        self.app.accounts = dioba_api.Accounts('http://127.0.0.1:9', token_file=os.path.join(self.tmp.name, 'none'))
        body = self.req('GET', '/admin', auth=auth)[1]
        self.assertIn('Dioba Sync accounts', body)
        self.assertIn('install-app.sh', body)
        self.app.accounts = dioba_api.Accounts('http://127.0.0.1:9', token='x' * 64)
        body = self.req('POST', '/admin/accounts/add', data={'token': self.app.form_token(), 'name': 'X', 'test': '1'}, auth=auth)[1]
        self.assertIn('answering', body)
        self.assertEqual(body.count('answering'), 1)
        self.assertEqual(self.req('POST', '/admin/accounts/add', data={'name': 'X', 'test': '1'}, auth=auth)[0], 403)

    def test_41_accounts_end_to_end_with_the_web_app(self):
        node = shutil.which('node')
        if not node:
            self.skipTest('Node.js is not installed')
        tmp, token = self.tmp.name, 'a' * 64
        with open(os.path.join(tmp, 'secret.key'), 'w') as fh:
            fh.write('c' * 64)
        with socket.socket() as so:
            so.bind(('127.0.0.1', 0))
            port = so.getsockname()[1]
        env = dict(os.environ, PORT=str(port), BASE_URL='http://localhost:%d' % port, DIOBA_APP_DB=os.path.join(tmp, 'app.db'),
                   DIOBA_APP_SECRET_FILE=os.path.join(tmp, 'secret.key'), DIOBA_BRIDGE_TOKEN=token, DIOBA_DEV_MAIL='1')
        proc = subprocess.Popen([node, '--disable-warning=ExperimentalWarning', os.path.join(SITE, 'app', 'server.js')], env=env,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            for _ in range(100):
                try:
                    urllib.request.urlopen('http://127.0.0.1:%d/studio/health' % port, timeout=1).read()
                    break
                except OSError:
                    time.sleep(0.1)
            self.app.accounts = dioba_api.Accounts('http://127.0.0.1:%d' % port, token=token)
            self.app.store.set_setting('admin_password', dioba_api.hash_password('correct horse battery'))
            auth, tok = 'admin:correct horse battery', self.app.form_token()
            s, body, _ = self.req('POST', '/admin/accounts/add', data={'token': tok, 'name': 'Moth <Test>', 'test': '1', 'sample': '1'}, auth=auth)
            self.assertEqual(s, 200)
            self.assertIn('Added Moth &lt;Test&gt;', body)
            self.assertIn('Sample data added', body)
            aid = re.search(r'name="id" value="(\d+)"', body).group(1)
            body = self.req('POST', '/admin/accounts/link', data={'token': tok, 'id': aid}, auth=auth)[1]
            self.assertIn('Login link for Moth &lt;Test&gt;', body)
            link = html_unescape(re.search(r'value="(http://localhost:%d/studio/auth\?token=[^"]+)"' % port, body).group(1))
            self.assertIn('/studio/auth?token=', link)
            body = self.req('POST', '/admin/accounts/add', data={'token': tok, 'name': 'Bad', 'email': 'not-an-email'}, auth=auth)[1]
            self.assertIn('notice warn', body)
            body = self.req('POST', '/admin/accounts/delete-tests', data={'token': tok}, auth=auth)[1]
            self.assertIn('Deleted 1 test account.', body)
            self.assertIn('No accounts yet.', body)
        finally:
            proc.terminate()
            proc.wait(10)

if __name__ == '__main__':
    unittest.main(verbosity=1)
