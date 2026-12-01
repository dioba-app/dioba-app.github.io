# Dioba Sync (beta): Google Sheet version, superseded

> **Superseded.** The plan changed on 2 December 2026: Dioba Sync is now a web app on dioba.app (Node.js, SQLite, the
> server's nginx), with email login links and the Steam key encrypted and locked to the server's address. This Apps Script
> version is kept for reference and its tested logic (Steam paging, restated dates, revenue rows, statements) can be
> reused in the web app. It is not developed further.

A Google Sheet that downloads a studio's Steam sales every day, works out what everyone on the
revenue share is owed with the same engine as the dioba.app calculator, and emails each person a
statement once the studio approves it.

Everything runs inside the studio's own Google Sheet. dioba.app never sees their sales or their key.

## What's in the sheet

| Tab | What it holds | Who fills it |
|---|---|---|
| Settings | Studio name, currency, first month, amount to recoup, games, Steam's cut, exchange rate, statement day, reply-to email | Studio |
| Team | Everyone on the revenue share: share %, from first euro or after recoupment, cap, flat pay, email | Studio |
| Revenue | Revenue received per month: Steam net sales, minus Steam's cut, times the exchange rate, plus other stores. *Steam's cut %*, *Exchange rate* and *Override* can be typed per month and are kept | Sheet (Override: studio) |
| Payouts | What each person is owed each month. *Paid*, *Paid on* and *Method* are for the studio and are kept | Sheet + studio |
| Statements | One row per person per month: Draft, then Approved (by the studio), then Sent | Sheet + studio |
| Imports | Monthly totals from CSV reports of other stores (itch.io, Epic, consoles, publishers). Rows can also be typed | Sheet + studio |
| Raw sales | Every Steam sales record, one row each, replaced date by date when Steam restates | Sheet |
| Log | Every connect, sync, import, draft and send, with the time | Sheet |

| Data | Where it's kept |
|---|---|
| Steam Financial Web API key | The sheet's private script storage (Document Properties), never in a cell, only sent to `partner.steam-api.com` |
| Sales, payouts, statements | The studio's own Google Sheet |
| Statement emails | Sent from the studio's own Google account, only after it approves them |

## How the Steam sync works

1. `GetChangedDatesForPartner` with the saved highwatermark (0 the first time) lists dates with new
   or recalculated sales.
2. For each date, `GetDetailedSales` is paged from `highwatermark_id` 0, sending back `max_id`, until
   `max_id` stops changing. That date's rows in *Raw sales* are replaced, never added twice.
3. The new highwatermark is saved only when every listed date is done. A first sync with years of
   sales can take longer than Google's 6-minute limit, so dates that don't fit wait in a hidden
   *Sync queue* tab and a follow-up run starts a minute later.
4. Revenue and payouts are recalculated. With daily sync on, this runs every morning around 06:00,
   and on the statement day it drafts last month's statements (it never sends them).

Reference: [Steamworks IPartnerFinancialsService](https://partner.steamgames.com/doc/webapi/IPartnerFinancialsService).

**Steam's cut:** Steam's documentation defines `net_sales_usd` as sales less returns and taxes, but does
not say whether Valve's share is already taken out. The sheet assumes it is not and subtracts
*Steam's cut %* (30% by default). Check this against a real Steam payout with the first beta studio,
and use *Override* on the Revenue tab for the amount that actually reached the bank when it differs.

## Making the template (once, for dioba.app)

You need a Google account. The template is the sheet beta studios copy.

**With clasp (recommended, keeps the code in this repo):**

```
npm install -g @google/clasp
clasp login
node sync/build.js
cd sync
clasp create --type sheets --title "Dioba Sync (beta)" --rootDir src
clasp push
```

**By hand:** create a Google Sheet called *Dioba Sync (beta)*, open *Extensions > Apps Script*, and
add each file from `sync/src` (the `.js` files as script files with the same names, `ImportDialog.html`
as an HTML file). In *Project Settings*, tick *Show "appsscript.json"* and replace its contents with
`sync/src/appsscript.json`. Run `node sync/build.js` first so `Engine.js` matches the calculator.

Then, in the sheet: reload, choose **Dioba > Set up this sheet**, and fill the Team tab with the
calculator's example team so studios see how it works. Share it as *Anyone with the link: Viewer*
and give studios the copy link: `https://docs.google.com/spreadsheets/d/<sheet id>/copy`.
A copy includes the script; the Steam key and sync state are not copied.

## What a beta studio does

1. Open the copy link and choose *Make a copy*.
2. In Steamworks, go to *Users & Permissions > Manage Groups* and create a **Financial API Group**.
   Its page shows the Financial Web API key. (Steam recommends limiting the key to fixed IP
   addresses. Google runs scripts from changing addresses, so the sheet can't use that lock.)
3. In the copy: **Dioba > Set up this sheet**, fill *Settings* and *Team*.
4. **Dioba > Connect Steam**, paste the key. Google asks for permission the first time. While the
   script is unverified it shows a warning: choose *Advanced > Go to Dioba Sync*.
5. **Dioba > Sync Steam now**, then **Dioba > Turn on daily sync**.
6. Each month: check the drafts on *Statements* (**Preview selected statement**), set *Status* to
   *Approved*, then **Dioba > Send approved statements**. Each person gets an email with a PDF.

Other stores: **Dioba > Import a sales report (CSV)**, pick the date and amount columns. Importing
the same store again replaces its months.

## Permissions the script asks for

| Permission | Why |
|---|---|
| See and edit this spreadsheet only | Read Team and Settings, write Revenue, Payouts, Statements |
| Connect to an external service | Call `partner.steam-api.com` (the manifest's `urlFetchWhitelist` lists only this host) |
| Run when you're not present | The daily sync |
| Send email as you | Statement emails, only after approval |
| Show dialogs | Menus, the CSV import and statement previews |

Before more than 100 people authorise it, Google requires the script to be verified
([Google](https://developers.google.com/apps-script/guides/client-verification)). Do that before the paid launch.

## Development

- `sync/src/Logic.js` holds the logic with no Google services; `Sheet.js`, `Steam.js`,
  `Statements.js` and `Menu.js` connect it to the sheet.
- `sync/src/Engine.js` is generated from `calculator/engine.js` by `node sync/build.js`. Don't edit it.
- Tests: `node tests/sync.test.js` (logic, fake Steam API) and `node tests/sync.sheet.test.js`
  (the whole script against a stand-in for Google Sheets).
- Not in the beta: the licence check with dioba.app (the beta is free) and the hosted version for publishers.
