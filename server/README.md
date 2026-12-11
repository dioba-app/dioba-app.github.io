# dioba.app API

A small server program behind dioba.app that stores:

- **Sign-ups** from `reserve.html` (founding spots) and `sheet.html` (the free Google Sheet), replacing the Google Forms.
- **Dioba Sync licence keys**, for when Sync becomes paid. The sheet will check its licence once a day, sending only the key and the sheet's ID.

It is one Python file (`dioba_api.py`) using only Python's standard library and SQLite: nothing to install with pip or npm.
nginx keeps serving the website; it only passes `/api/` and `/admin` to this program on `127.0.0.1:8787`.

| Part | Where on the server |
|---|---|
| Program | `/opt/dioba-api/dioba_api.py` |
| Database | `/var/lib/dioba-api/dioba.db` (outside the website folder, readable only by the `dioba-api` user) |
| Service | `dioba-api` (systemd), restarts by itself if it stops |

## Install (once)

Every form on the site sends only to this API; nothing goes to Google Forms any more. If the API is down, the forms say they can't reach dioba.app and ask the person to try again. `node tests/site_links.test.js` fails if a page ever links to Google Forms again.

1. Get the latest repo on the server (as you do now), then run:

   ```
   sudo sh server/install.sh
   ```

   It checks Python and SQLite, creates a `dioba-api` system user, copies the program, and starts the service.
2. Copy `server/dioba-api.nginx.conf` to `/etc/nginx/snippets/dioba-api.conf`, and include it in dioba.app's
   **HTTPS** server block (the one with `listen 443`, in `/etc/nginx/sites-enabled/dioba.app`), not the port 80
   block that Certbot turned into a redirect:

   ```
   include snippets/dioba-api.conf;
   ```

   Then `nginx -t && systemctl reload nginx`. Check: `curl -s https://dioba.app/api/health` prints `ok`, and a
   made-up address shows the branded 404 page. After an update that changes the file, copy it again and reload.

3. Set the admin password (12+ characters):

   ```
   sudo -u dioba-api python3 /opt/dioba-api/dioba_api.py set-password --db /var/lib/dioba-api/dioba.db
   ```

4. Run `sudo dioba-update-site` so the website gets the new forms.
5. Check: `https://dioba.app/api/health` says `ok`, then send yourself a test reservation and see it on
   `https://dioba.app/admin` (user `admin`). Delete it there afterwards.
6. Put the Google Sheet's copy link in `assets/site.js` (`sheetCopy`), so people get it after the form.

## Update

After a new version is pushed, on the server (as root):

```
dioba-update-site
sh /opt/dioba-site/server/install.sh
sh /opt/dioba-site/server/install-nginx.sh
```

The install step replaces the program and restarts it; the database stays. The nginx step is only needed when one of the nginx files changed.

`/opt/dioba-site` is the git checkout; it isn't web-served, and installs always run from there. `dioba-update-site`
publishes only the website's own files to `/var/www/dioba` (an allowlist: the root `*.html` pages, `assets/`,
`calculator/`, `blog/`, `robots.txt`, `sitemap.xml`, `llms.txt`, `site.webmanifest` and `.well-known/security.txt`) and deletes
anything else there. When `server/dioba-update-site` itself changes:
`install -m 755 /opt/dioba-site/server/dioba-update-site /usr/local/bin/dioba-update-site`.

### Publish on its own every 15 minutes (for the blog)

The weekly blog task pushes each new post to GitHub. This timer runs `dioba-update-site` every 15 minutes, so the
post goes live without anyone logging in. It publishes only what is on `main`, and does nothing when nothing changed.
Install once, as root:

```
dioba-update-site
install -m 755 /opt/dioba-site/server/dioba-update-site /usr/local/bin/dioba-update-site
install -m 644 /opt/dioba-site/server/dioba-update-site.service /opt/dioba-site/server/dioba-update-site.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now dioba-update-site.timer
dioba-update-site
```

Check it with `systemctl list-timers dioba-update-site.timer` and `journalctl -u dioba-update-site -n 20`. To stop it:
`systemctl disable --now dioba-update-site.timer`.

## nginx files

All of dioba.app's nginx configuration is in this folder. Where each file goes:

| File here | On the server |
|---|---|
| `dioba.app.nginx.conf` | `/etc/nginx/sites-available/dioba.app` (the site; Certbot's certificate lines are kept as they are) |
| `dioba-api.nginx.conf` | `/etc/nginx/snippets/dioba-api.conf` (the apps, rate limits, blocked paths, error pages) |
| `dioba-headers.nginx.conf` | `/etc/nginx/snippets/dioba-headers.conf` (CSP and the other headers for the static pages) |
| `dioba-headers-app.nginx.conf` | `/etc/nginx/snippets/dioba-headers-app.conf` (HSTS, Permissions-Policy, COOP: every response) |
| `dioba-http.nginx.conf` | `/etc/nginx/conf.d/dioba-http.conf` (`server_tokens off` and the rate-limit zones) |
| `default-catchall.nginx.conf` | `/etc/nginx/sites-available/default` (no answer for names this server doesn't host) |

The CSP allows scripts only from dioba.app's own files, so pages must not contain inline `<script>` code (JSON-LD
data blocks are fine) or `on...=` attributes: put code in a `.js` file. `tests/site_publish.test.js` checks this.
To install them all: `sh /opt/dioba-site/server/install-nginx.sh`. It backs up each file it replaces, runs `nginx -t`,
and puts the backups back if the test fails; it prints the command to undo it later
(`sh /opt/dioba-site/server/install-nginx.sh --rollback <stamp>`).

## Admin page

`https://dioba.app/admin`, user `admin`:

- **Gate**: the plan's first check, "yes" to paying for Dioba Sync: 10 answers from at least 7 different studios.
- **Founding spot reservations** and **Google Sheet requests**, newest first, with **Delete** (for GDPR erasure requests).
- **Download sign-ups (CSV)**.
- **Import from Google Forms**: upload a responses CSV (Google Forms > Responses > Download responses). Columns are found from the question titles, original dates are kept, and people already in the database are never overwritten, so importing twice is safe. Answers that don't match a known column go into the note.
- **Dioba Sync accounts**: add beta and test accounts for the web app (a test account can get a sample game, six
  months of revenue and three people), get a one-time **Login link** to try an account in a private window, email an
  invite, and delete accounts. These live in the web app's database; see `app/README.md`. If the section says it isn't
  connected, run `sh /opt/dioba-site/app/install-app.sh` as root.
- **Dioba Sync licences**: create a key (`DIOBA-XXXX-XXXX-XXXX-XXXX`), revoke or restore it, and see how many sheets use it and when it last checked in.

Ten wrong passwords from one address lock it out for 15 minutes. Admin forms carry a token, so other sites can't submit them.

## Backups

The database is one file. A safe copy while it runs:

```
sudo -u dioba-api sqlite3 /var/lib/dioba-api/dioba.db ".backup /var/lib/dioba-api/backup-$(date +%F).db"
```

Or export the sign-ups: `sudo -u dioba-api python3 /opt/dioba-api/dioba_api.py export --db /var/lib/dioba-api/dioba.db > signups.csv`.

## Privacy

- IP addresses are not stored with sign-ups. They are only kept in memory for an hour to limit spam (8 sign-ups per address per hour) and failed admin logins.
- The program logs only the method and path of each request, never form contents.
- A hidden form field catches bots; their sign-ups look successful but are never saved.
- The same email on the same form updates the earlier answer instead of adding a duplicate.

## API

| Route | What it does |
|---|---|
| `POST /api/signup` | Fields: `kind` (`reserve` or `sheet`), `email`, `name`, `studio`, `game`, `on_steam` (`yes`/`soon`/`no`), `team_size`, `pay99` (`yes`/`maybe`/`no`, required for `reserve`), `note`, `updates`. JSON in and out, or a normal form post that redirects to `/thanks.html` |
| `POST /api/licence/check` | JSON `{"key": "DIOBA-...", "sheet": "<spreadsheet id>"}` → `{"valid": true, "plan": "...", "expires_at": ""}` or `{"valid": false, "reason": "unknown" / "revoked" / "expired"}` |
| `GET /api/health` | `ok` |

## Local testing

```
python3 server/dioba_api.py serve --port 8788 --db ./dev.db --static .
python3 server/dioba_api.py set-password --db ./dev.db
```

Then open `http://localhost:8788/reserve.html` and `http://localhost:8788/admin`. Tests: `python3 tests/api_test.py`.
