# Dioba Sync web app

The Dioba Sync web app from the plan, at **https://dioba.app/studio/**. Studios log in with an emailed link (no
passwords), connect Steam, and see their monthly revenue. Every morning a timer downloads new and changed Steam sales.
They add the people they pay, see everyone's payouts, review and send monthly statements, and mark them paid.
Each collaborator gets a private link to their own statements.

Node.js only, no npm packages: SQLite comes built into Node (`node:sqlite`, Node 22.13 or newer).

| Part | Where on the server |
|---|---|
| Code | `/opt/dioba-app` |
| Database | `/var/lib/dioba-app/dioba-app.db` (only the `dioba-app` user can read it) |
| Encryption key | `/etc/dioba-app/secret.key` (root and `dioba-app` only). **Back it up**: without it, saved Steam keys can't be read |
| Daily run | `dioba-sync.timer`, every morning around 06:15 server time |
| Web app | `dioba-studio` service on 127.0.0.1:8790, behind nginx at `/studio/` |
| Settings | `/etc/dioba-app/app.env` (Resend key, sender, server address) |
| Command | `dioba-app` (as root) |

## Install or update (as root)

```
dioba-update-site
sh /var/www/dioba/app/install-app.sh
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

1. **nginx**: the `/studio/` lines are in `server/dioba-api.nginx.conf`. Copy it again and reload:
   `cp /var/www/dioba/server/dioba-api.nginx.conf /etc/nginx/snippets/dioba-api.conf && nginx -t && systemctl reload nginx`
2. **Resend** (login and statement emails):
   - In Resend, add the domain `dioba.app` and add the DNS records it shows at your domain registrar. Wait until
     Resend says *Verified*.
   - Create an API key with *Sending access*.
   - On the server: `nano /etc/dioba-app/app.env`, put the key after `RESEND_API_KEY=`, save, then
     `systemctl restart dioba-studio`.
3. **Invite a studio** (only invited studios can log in during the beta): `dioba-app add-studio "Studio" lead@studio.example`.
   They go to https://dioba.app/studio/, enter that email, and get a login link.

## Team, payouts and statements

- **Team** page: the amount to recoup first, and each person's share (of all revenue, or of revenue after
  recoupment), cap, and flat pay (once upfront, or every month). Up to 50 people.
- **Payouts** page: every month's payouts, worked out by `calculator/engine.js`, the free calculator's engine,
  unchanged (the install copies it to `/opt/dioba-app/lib/engine.js`).
- A month's page shows each person's statement. The studio ticks "I checked these amounts" and presses Send:
  each person with an email gets their amount and a private link; replies go to the studio's email. The numbers
  are saved exactly as sent. If they change later (a corrected Steam day, a new override), the month shows
  "Changed since sent" and only those statements are sent again. Sent statements can be marked paid (date, method).
- The private link (`/studio/s/...`) needs no login and shows only that person's sent statements. It's stored as a
  hash to look it up, and encrypted so the studio can copy it. "Make a new link" stops the old one.

In the web app a studio can connect Steam (the key is checked with Steam, then stored encrypted; the page shows this
server's address for Steam's allowed list), press *Sync now*, set its currency, Steam's cut, exchange rate, first month
and games, correct any month (other stores, the amount actually received), and delete everything.

Security: login links work once for 15 minutes and are confirmed with a button (so email scanners can't use them);
tokens and sessions are stored only as hashes; cookies are `HttpOnly`, `Secure`, `SameSite=Lax`; every form needs a
CSRF token and must come from dioba.app; login requests are rate limited; unknown emails get the same answer as
known ones.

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

`node tests/app_web.test.js`: login links (once only, through a button), unknown emails, CSRF and other-site forms,
connecting a wrong and a right key, revenue with settings and overrides, rate limits, and delete everything.

`node tests/app_team.test.js`: the deal and team checks, payouts against the engine (recoupment, caps), another
studio being unable to see or change anyone, sending (tick needed, private link, reply-to, nothing sent twice, a failed
email retried), corrections sent again, paid and undo, new links, and deleting people and studios.

`node tests/app_sync.test.js`: paging, corrected dates, resuming after a failure, partial first syncs, the key being
encrypted at rest and bound to its studio, deleting everything, and keys never appearing in errors or logs.
