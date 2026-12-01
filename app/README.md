# Dioba Sync: server prototype

The first piece of the Dioba Sync web app from the plan: for each studio, download new and changed Steam sales every
morning and save them to a database. There's no web interface yet; you run it from the server's command line.
Logins, the team, payouts and statements come next.

Node.js only, no npm packages: SQLite comes built into Node (`node:sqlite`, Node 22.13 or newer).

| Part | Where on the server |
|---|---|
| Code | `/opt/dioba-app` |
| Database | `/var/lib/dioba-app/dioba-app.db` (only the `dioba-app` user can read it) |
| Encryption key | `/etc/dioba-app/secret.key` (root and `dioba-app` only). **Back it up**: without it, saved Steam keys can't be read |
| Daily run | `dioba-sync.timer`, every morning around 06:15 server time |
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

`node tests/app_sync.test.js`: paging, corrected dates, resuming after a failure, partial first syncs, the key being
encrypted at rest and bound to its studio, deleting everything, and keys never appearing in errors or logs.
