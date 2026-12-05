# Dioba Sync web app

The Dioba Sync web app from the plan, at **https://dioba.app/studio/**. Studios log in with an emailed link (no
passwords), connect Steam, and see their monthly revenue. Every morning a timer downloads new and changed Steam sales.
A studio can have several games, each with its own Steam app IDs, deal, team and statements. Studios without a
Steam key (or with other stores) import sales reports as CSV files. They add the people they pay, see everyone's
payouts, review and send monthly statements, and mark them paid. Each collaborator gets a private link to their own
statements. A history page records every change.

Node.js only, no npm packages: SQLite comes built into Node (`node:sqlite`, Node 22.13 or newer).

| Part | Where on the server |
|---|---|
| Code | `/opt/dioba-app` |
| Database | `/var/lib/dioba-app/dioba-app.db` (only the `dioba-app` user can read it) |
| Encryption key | `/etc/dioba-app/secret.key` (root and `dioba-app` only). It's inside every backup |
| Backup key | `/etc/dioba-app/backup.key` (root only). **Keep a copy away from the server**: without it, backups can't be read |
| Daily run | `dioba-sync.timer`, every morning around 06:15 server time |
| Nightly backup | `dioba-backup.timer`, around 03:30 server time; settings in `/etc/dioba-app/backup.env`; command `dioba-backup` |
| Web app | `dioba-studio` service on 127.0.0.1:8790, behind nginx at `/studio/` |
| Settings | `/etc/dioba-app/app.env` (Resend key, sender, server address) |
| Command | `dioba-app` (as root) |

## Install or update (as root)

```
dioba-update-site
sh /opt/dioba-site/app/install-app.sh
```

It checks Node.js, creates the `dioba-app` user, copies the code, creates the encryption key once, and turns on the
daily timer. Run it again after every update; the database and key stay.

If Node.js is missing or older than 22.13, install Node.js 22 LTS or 24 LTS first ([nodejs.org](https://nodejs.org/en/download)).

## Try it with a studio's real key

1. The studio creates a Financial API Group in Steamworks (Users & Permissions > Manage Groups) and, under
   *Manage WebAPI Key*, allows this server's address: **38.242.241.27**.
2. On the server:

```
dioba-app add-studio "Studio name" lead@studio.example
dioba-app set-key 1
dioba-app sync 1
dioba-app report 1
```

`set-key` asks for the key without showing it, checks it with Steam, and stores it encrypted (AES-256-GCM).
`report` prints net Steam sales per month and game, in US dollars, for checking against Steamworks.

Other commands: `dioba-app studios` (status of every studio), `dioba-app delete-studio 1` (deletes the studio and
everything stored for it). Daily runs: `systemctl list-timers dioba-sync.timer`; logs: `journalctl -u dioba-sync -n 50`.

## Turn on the web app (once)

1. **nginx**: the `/studio/` lines are in `server/dioba-api.nginx.conf`. Copy it again and reload (also after an
   update that changes it; the December 2026 games release raised the upload size to 6 MB for sales reports):
   `sh /opt/dioba-site/server/install-nginx.sh`
2. **Resend** (login and statement emails):
   - In Resend, add the domain `dioba.app` and add the DNS records it shows at your domain registrar. Wait until
     Resend says *Verified*.
   - Create an API key with *Sending access*.
   - On the server: `nano /etc/dioba-app/app.env`, put the key after `RESEND_API_KEY=`, save, then
     `systemctl restart dioba-studio`.
3. **Invite studios** (only invited studios can log in during the beta) under *Dioba Sync accounts* on
   https://dioba.app/admin, or with `dioba-app add-studio "Studio" lead@studio.example`. They go to
   https://dioba.app/studio/, enter that email, and get a login link.

## Accounts on dioba.app/admin

The admin page of the sign-ups API (`server/`, behind its admin password) has a *Dioba Sync accounts* section. It
reaches this app through `http://127.0.0.1:8790/internal/`, which nginx never forwards and which only answers with the
token in `/etc/dioba-app/bridge.token` (made by `install-app.sh`, copied to `/etc/dioba-api/bridge.token` for the API).
On it:

- **Add an account**: a studio name and email. Tick *Email them an invite* to send a welcome email whose login button
  works once, for 3 days.
- **Test accounts**: the email is optional (one like `test-1-ab12@example.com` is made up), and *Fill it with a sample
  game* adds six months of revenue, an amount to recoup and three people with different deals. The sample people's
  statements go to the email in *Sample statements go to* (empty: they have no email, so nothing can be sent).
- **Login link** next to an account: a one-time link (60 minutes) to open that account. Open it in a private window,
  so you stay logged in to your own account in your normal window.
- **Delete**: test accounts with one button (or all at once); real accounts only after typing their email.
- Everything done there is listed under *Recent account actions*.

## Games

The studio page (`/studio/`) has the Steam connection, the list of games, the currency, the history and "Delete
everything". Each game (`/studio/games/<id>`) has its own tabs: **Revenue**, **Team**, **Payouts and statements** and
**History**. Steam sales belong to the studio; each game counts the sales of its own Steam app IDs (empty = all, which
only makes sense with one game; the studio page warns about this). Up to 20 games; a studio always keeps at least
one, and deleting a game needs its name typed.

Databases from before games are upgraded when the app starts: each studio gets one game called "My game" with its
old settings, and its revenue corrections and team move into it. Statements and links keep working.

## Importing sales reports

On a game's Revenue page: choose the store and a CSV file (up to 5 MB). Dioba reads comma, semicolon or tab separated
files in UTF-8, UTF-16 or Latin-1, skips title lines above the header, and guesses the date and amount columns. The
studio checks them, optionally keeps only rows where a column equals a value (e.g. one game in a publisher's report),
sets the exchange rate and any store cut still to take off, and sees the monthly totals before pressing Import. Dates
like 2026-08-31, 31/08/2026, 08/31/2026, 31.08.2026 and "Aug 2026" work; amounts like 1,234.56, 1.234,56, (3.20) and
$12.50 too. A second import from the same store for the same months shows a warning, since it would count twice.
Only the monthly totals are kept; the uploaded file is deleted on import (or after a day).

## History

Every change made in the web app is recorded with the time and the studio's login email: revenue settings and month
corrections, imports, games, deals, people (with old and new values), private links, statements sent and payments
marked. Entries are never edited; they're deleted only with "Delete everything".

## Team, payouts and statements

- **Team** page: the amount to recoup first, and each person's share (of all revenue, or of revenue after
  recoupment), cap, and flat pay (once upfront, or every month). Up to 50 people per game.
- **Payouts** page: every month's payouts, worked out by `calculator/engine.js`, the free calculator's engine,
  unchanged (the install copies it to `/opt/dioba-app/lib/engine.js`).
- A month's page shows each person's statement. The studio ticks "I checked these amounts" and presses Send:
  each person with an email gets their amount and a private link; replies go to the studio's email. The numbers
  are saved exactly as sent. If they change later (a corrected Steam day, a new override), the month shows
  "Changed since sent" and only those statements are sent again. Sent statements can be marked paid (date, method).
- The private link (`/studio/s/...`) needs no login and shows only that person's sent statements. It's stored as a
  hash to look it up, and encrypted so the studio can copy it. "Make a new link" stops the old one.

In the web app a studio can connect Steam (the key is checked with Steam, then stored encrypted; the page shows this
server's address for Steam's allowed list), press *Sync now*, set its currency and, per game, Steam's cut, exchange
rate, first month and app IDs, correct any month (other stores, the amount actually received), and delete everything.
The public page https://dioba.app/security.html explains all of this for studios.

Security: login links work once for 15 minutes and are confirmed with a button (so email scanners can't use them);
tokens and sessions are stored only as hashes; the cookie is `__Host-dioba_session` (`HttpOnly`, `Secure`,
`SameSite=Lax`, `Path=/`); a session ends after 7 days without use and 30 days after login at the latest; every form
needs a CSRF token and must come from dioba.app; login requests are rate limited (by the app and by nginx); unknown
emails get the same answer as known ones. `tests/app_isolation.test.js` checks that one studio can't open or change
another's games, revenue, imports, team, payouts or statements by changing numbers in an address.

## Paid plans (Paddle)

Paddle is the merchant of record: it takes the payment, charges and pays the VAT, and sends the invoice. Three plans:
**Indie** (€19 a month or €190 a year: up to 3 games, 3 logins), **Studio** (€39 / €390: up to 10 games, 10 logins) and **Publisher** (€99 / €990: unlimited games and logins, with a safety ceiling of 100 and 50; priority support). **Extras** (Indie and Studio): +1 game for €5 a month or €50 a year, +1 login for €3 a month or €30 a year, as extra items on the same Paddle subscription (`PADDLE_PRICE_EXTRA_{GAME,LOGIN}_{MONTHLY,YEARLY}`); owners set them in Settings, see Paddle's price and confirm. **Founding studios**: the first 10 studios to choose a plan get 50% off it for as long as they keep one (a recurring Paddle discount, `PADDLE_DISCOUNT_FOUNDING`, added to their first checkout; it stays when they change plan). A plan's limits only stop a studio adding games or people; nothing is removed. Owners change plan in the panel (prorated at once by Paddle). The plans are on the website's pricing section; each button opens /studio/plans?choice=plan:period, which asks the
owner to log in if needed (and comes back), confirms the plan and starts Paddle's checkout. In the app, **Settings**
(/studio/settings: currency, plan, people, deleting the studio) shows the plan; a paying owner changes it there and
manages it (invoices, card, cancelling) in Paddle's portal through *Manage billing*. Editors and viewers see the plan but can't change it.

- Nothing is charged, offered or blocked until the Paddle settings are in `/etc/dioba-app/app.env`.
- Every studio that exists before plans are required is **free** (the beta studios) and never needs a plan.
  `dioba-app set-free you@example.com off` takes that away from one studio; `... on` gives it back.
- `BILLING_REQUIRED=1` turns plans on for everyone else: new studios are made without the free mark, and a studio with
  neither a plan nor the free mark becomes read-only (nothing is deleted) until its owner chooses a plan.
- How it works: the owner's choice creates a Paddle transaction (the app remembers which studio it's for) and sends them
  to `/studio/billing/pay`, the only page allowed to load Paddle's script and checkout. After the payment Paddle calls
  `/studio/paddle/webhook`; the app checks the `Paddle-Signature` (HMAC-SHA256, at most 5 seconds old), then reads the
  subscription's current state from Paddle's API, so events arriving out of order can't confuse it. Each event is
  handled once; if handling fails the app answers 500 and Paddle tries again later.

Setup (start in Paddle's **sandbox**, where test cards work, then repeat in the live account):

1. In Paddle: *Catalog > Products*: a product per plan with its prices: Indie €19/month and €190/year; Studio €39/month
   and €390/year; Publisher €99/month and €990/year. Copy each price's ID (`pri_...`) into the matching `PADDLE_PRICE_*`
   line. *Catalog > Discounts*: "Founding studio", 50%, recurring with no end, for those six prices; its ID (`dsc_...`)
   goes in `PADDLE_DISCOUNT_FOUNDING`.
2. *Checkout > Checkout settings*: set the default payment link to `https://dioba.app/studio/billing/pay`, and add
   dioba.app as an approved domain if Paddle asks.
3. *Developer tools > Authentication*: an **API key** (`pdl_sdbx_apikey_...`) with permissions to write transactions, read
   subscriptions and write customer portal sessions, and a **client-side token** (`test_...`).
4. *Developer tools > Notifications*: a destination `https://dioba.app/studio/paddle/webhook` for the events
   `transaction.completed` and all `subscription.*` events. Copy its **secret key** (`pdl_ntfset_...`).
5. On the server: `nano /etc/dioba-app/app.env`, fill in the `PADDLE_*` lines (`PADDLE_ENV=sandbox` for now), then
   `systemctl restart dioba-studio`. The Plan panel appears. Buy a plan with Paddle's test card and check
   the panel turns *Active*. Then switch to the live account's keys, prices and secret, with `PADDLE_ENV=production`.

Tests: `node tests/app_billing.test.js` (a fake Paddle API with real signatures).

## Alerts and sandboxing

- If a Dioba service fails (`dioba-studio`, `dioba-sync`, `dioba-backup`, `dioba-api`), `dioba-alert@.service`
  emails hello@dioba.app (`ALERT_TO` in `/etc/dioba-app/app.env`) with its last log lines, through Resend.
- Every morning `dioba-check.timer` checks that the certificate has more than 14 days left and the disk is under 85%
  full, and emails if not. Try it: `systemctl start dioba-check` (logs: `journalctl -u dioba-check`); test email:
  `systemd-run --wait --pipe -p User=dioba-app -p Group=dioba-app -p EnvironmentFile=/etc/dioba-app/app.env /usr/bin/env node /opt/dioba-app/alert.js test`.
- Each service also gets a sandbox drop-in (`/etc/systemd/system/<unit>.d/hardening.conf`, from `app/systemd/`): no
  root powers (the backup keeps only cross-owner file access), a system-call filter, network limited to IP and
  local sockets, and private files by default. Check with `systemd-analyze security <unit>`. To undo one: delete its
  `hardening.conf`, then `systemctl daemon-reload && systemctl restart <unit>`.

## Backups

Every night `dioba-backup run`:

1. Takes a consistent copy of both databases while the apps keep running: Dioba Sync's
   (`/var/lib/dioba-app/dioba-app.db`) and the sign-ups and licences (`/var/lib/dioba-api/dioba.db`).
   It adds `secret.key`, so saved Steam keys can be read after a restore.
2. Compresses it and encrypts it with AES-256-GCM using the backup key, and keeps the last 3 on this server in
   `/var/backups/dioba`.
3. Uploads it to off-server storage, downloads it again, and test-restores it: decrypts it and runs SQLite's
   integrity check on each database. This is the test restore the plan asks for, every night instead of monthly.
4. Deletes backups in storage older than 30 days (`BACKUP_KEEP_DAYS`), always keeping the newest 7.

If any step fails, the job fails: `systemctl status dioba-backup` and `journalctl -u dioba-backup -n 50` show why.
Until storage is set up it fails every night on purpose, because the backup is then only on this server.

### Set it up (once)

1. **Save the backup key somewhere safe**, e.g. in your password manager: `cat /etc/dioba-app/backup.key`.
   Without it, no backup can be read, so it must not live only on this server.
2. **Create a bucket** with any S3-compatible storage, ideally at a different company from Contabo so one outage
   can't take both (Backblaze B2 costs about $6 per TB a month; a few MB of Dioba data is effectively free).
   Create an application key that can only read and write that bucket.
3. `nano /etc/dioba-app/backup.env` and fill in `S3_ENDPOINT` (e.g. `https://s3.eu-central-003.backblazeb2.com`),
   `S3_REGION` (e.g. `eu-central-003`), `S3_BUCKET`, `S3_ACCESS_KEY` and `S3_SECRET_KEY`.
4. Run `dioba-backup run` and check that it ends with "test-restored". `dioba-backup list` shows what's stored.

### Restore

```
dioba-backup restore latest /root/restore
systemctl stop dioba-studio dioba-api
cp /root/restore/dioba-app.db /var/lib/dioba-app/dioba-app.db && chown dioba-app:dioba-app /var/lib/dioba-app/dioba-app.db
cp /root/restore/dioba-api.db /var/lib/dioba-api/dioba.db && chown dioba-api:dioba-api /var/lib/dioba-api/dioba.db
rm -f /var/lib/dioba-app/dioba-app.db-wal /var/lib/dioba-app/dioba-app.db-shm /var/lib/dioba-api/dioba.db-wal /var/lib/dioba-api/dioba.db-shm
systemctl start dioba-studio dioba-api
```

On a new server, install first (`dioba-update-site`, `sh /opt/dioba-site/app/install-app.sh`, the API's install),
put the saved backup key in `/etc/dioba-app/backup.key` and the storage settings in `backup.env`, then restore as
above and also copy `/root/restore/secret.key` to `/etc/dioba-app/secret.key`. Any backup can be checked without
restoring it with `dioba-backup verify latest`.

## How the sync works

1. If nothing is queued, ask Steam (`GetChangedDatesForPartner`) which dates changed since the saved highwatermark,
   and queue them.
2. For each queued date, download every page of `GetDetailedSales` and replace that date's rows in one transaction,
   so a date Steam corrects later is never counted twice.
3. Save Steam's new highwatermark only when the queue is empty. A run that stops part-way keeps its queue, and the
   next run continues where it left off.

Amounts are stored as whole ten-thousandths of a dollar (Steam's four decimals), so sums are exact.
Reference: [Steamworks IPartnerFinancialsService](https://partner.steamgames.com/doc/webapi/IPartnerFinancialsService).

## Tests

`node tests/app_admin.test.js`: /internal/ refused without the token or through nginx, adding real and test accounts
(made-up emails, duplicates), sample data that adds up, invites whose link lasts 3 days, login links, nothing emailed to
made-up addresses, deleting (confirmations, all test accounts) and older databases. `python3 tests/api_test.py` also
runs this app to test the admin page's buttons end to end.

`node tests/app_web.test.js`: login links (once only, through a button), unknown emails, CSRF and other-site forms,
connecting a wrong and a right key, revenue with settings and overrides, rate limits, and delete everything.

`node tests/app_games.test.js`: upgrading a database from before games, reading amounts, dates and CSV files in
common formats, each game counting only its Steam apps and having its own team and statements, a CSV upload checked
and imported into one game (with a filter, rate and cut, the overlap warning, and removal), uploads that are refused,
the history (per game and per studio, never another studio's), and deleting games.

`node tests/app_team.test.js`: the deal and team checks, payouts against the engine (recoupment, caps), another
studio being unable to see or change anyone, sending (tick needed, private link, reply-to, nothing sent twice, a failed
email retried), corrections sent again, paid and undo, new links, and deleting people and studios.

`node tests/backup.test.js`: both databases and the secret key in each backup, nothing readable without the key,
a wrong key or a changed byte refused, changes still in SQLite's write-ahead log included, upload with signed
requests against a fake S3 server, download and test restore, keeping 3 local copies, deleting old backups but never
the newest 7, a wrong storage secret, and restoring into an empty folder only. The request signing is also checked
against the example in AWS's Signature Version 4 documentation.

`node tests/app_sync.test.js`: paging, corrected dates, resuming after a failure, partial first syncs, the key being
encrypted at rest and bound to its studio, deleting everything, and keys never appearing in errors or logs.
